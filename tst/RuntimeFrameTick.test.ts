import { jest } from "@jest/globals";
import { PerspectiveCamera } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { TextDecoder } from "util";
import { BehaveEngineNode } from "../src/BasicBehaveEngine/BehaveEngineNode";
import { registerGLTFInteractivity } from "../src/integrations/GLTFInteractivityPlugin";
import { getInteractivityRuntime, type InteractivityRuntime } from "../src/integrations/InteractivityRuntime";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const GLTF = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "HUD" }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: { KHR_interactivity: { graph: 0, graphs: [{}] } },
};

const ON_TICK_GRAPH = {
    types: [{ signature: "float" }],
    declarations: [{ op: "event/onTick" }],
    nodes: [{ declaration: 0 }],
};

// on every tick: /nodes/0/translation = activeCamera/position (a HUD following the camera)
const FOLLOW_CAMERA_GRAPH = {
    types: [{ signature: "float3" }],
    declarations: ["event/onTick", "pointer/get", "pointer/set"].map(op => ({ op })),
    nodes: [
        { declaration: 0, flows: { out: { node: 2, socket: "in" } } },
        { declaration: 1, configuration: { pointer: { value: ["/extensions/KHR_interactivity/activeCamera/position"] }, type: { value: [0] } } },
        { declaration: 2, configuration: { pointer: { value: ["/nodes/0/translation"] }, type: { value: [0] } }, values: { value: { node: 1, socket: "value" } } },
    ],
};

beforeAll(() => {
    if (globalThis.TextDecoder === undefined) {
        Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: TextDecoder });
    }
});

async function runtimeSetup() {
    const loader = new GLTFLoader();
    registerGLTFInteractivity(loader, { autoStart: false });
    const gltf = await loader.parseAsync(JSON.stringify(GLTF), "");
    const runtime = getInteractivityRuntime(gltf) as InteractivityRuntime;
    const camera = new PerspectiveCamera();
    runtime.setCamera(camera);
    const state = { ticks: 0, failFromTick: Infinity };
    runtime.engine.processNodeStarted = (node: BehaveEngineNode) => {
        if (node.name === "OnTick" && ++state.ticks >= state.failFromTick) throw new Error(`tick ${state.ticks} failed`);
    };
    return { runtime, camera, state, node: runtime.model.scene.getObjectByName("HUD")! };
}

test("while the host reports frames the graph ticks once per frame and reads that frame's camera", async () => {
    const { runtime, camera, state } = await runtimeSetup();
    try {
        runtime.decorator.loadBehaveGraph(FOLLOW_CAMERA_GRAPH);
        expect(state.ticks).toBe(1);
        runtime.frame();
        // the tick that was already on the timer still runs, after that ticks wait for frames
        await wait(80);
        expect(state.ticks).toBe(2);
        for (let frame = 3; frame <= 5; frame++) {
            camera.position.set(frame, 2 * frame, 0);
            runtime.frame();
            expect(state.ticks).toBe(frame);
            expect(runtime.decorator.getPathValue("/nodes/0/translation")).toEqual([frame, 2 * frame, 0]);
        }
        // frames stop coming: the fallback timer takes over, then the regular timer at the engine fps
        await wait(450);
        expect(state.ticks).toBeGreaterThan(7);
    } finally {
        runtime.dispose();
    }
});

test("without frames the graph keeps ticking on the timer", async () => {
    const { runtime, state } = await runtimeSetup();
    try {
        runtime.decorator.loadBehaveGraph(ON_TICK_GRAPH);
        await wait(120);
        expect(state.ticks).toBeGreaterThan(3);
    } finally {
        runtime.dispose();
    }
});

test("a graph error in a frame tick does not escape frame() and is rethrown outside the frame", async () => {
    const { runtime, state } = await runtimeSetup();
    try {
        runtime.decorator.loadBehaveGraph(ON_TICK_GRAPH);
        runtime.frame();
        await wait(40);
        expect(state.ticks).toBe(2);
        state.failFromTick = 3;
        const realSetTimeout = globalThis.setTimeout;
        const outsideFrame: Array<() => void> = [];
        const setTimeoutSpy = jest.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number) => {
            if (ms === undefined) { outsideFrame.push(callback); return 0; }
            return realSetTimeout(callback, ms);
        }) as unknown as typeof setTimeout);
        try {
            expect(() => runtime.frame()).not.toThrow();
        } finally {
            setTimeoutSpy.mockRestore();
        }
        expect(outsideFrame).toHaveLength(1);
        expect(() => outsideFrame[0]()).toThrow("tick 3 failed");
        // the failing tick stops the graph; further frames are harmless
        expect(() => runtime.frame()).not.toThrow();
        expect(state.ticks).toBe(3);
    } finally {
        runtime.dispose();
    }
});

test("disposing the runtime cancels a tick waiting for the next frame", async () => {
    const { runtime, state } = await runtimeSetup();
    runtime.decorator.loadBehaveGraph(ON_TICK_GRAPH);
    runtime.frame();
    await wait(40);
    expect(state.ticks).toBe(2);
    runtime.dispose();
    runtime.frame();
    await wait(300);
    expect(state.ticks).toBe(2);
});
