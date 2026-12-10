/** @jest-environment node */
import { FreeCamera, MeshBuilder, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { jest } from "@jest/globals";
import { BasicBehaveEngine } from "../src/BasicBehaveEngine/BasicBehaveEngine";
import { BehaveEngineNode } from "../src/BasicBehaveEngine/BehaveEngineNode";
import { BabylonDecorator } from "../src/decorators/BabylonDecorator";
import { TestEventBus } from "./assets/sampleAssetHarness";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const ON_TICK_GRAPH = {
    types: [{ signature: "float" }],
    declarations: [{ op: "event/onTick" }],
    nodes: [{ declaration: 0 }],
};

// on every tick: counter += 1; /nodes/0/translation = [counter, 0, 0]
const TRANSLATE_ON_TICK_GRAPH = {
    types: [{ signature: "float" }, { signature: "float3" }],
    variables: [{ type: 0, value: [0] }],
    declarations: ["event/onTick", "variable/get", "math/add", "variable/set", "math/combine3", "pointer/set"].map(op => ({ op })),
    nodes: [
        { declaration: 0, flows: { out: { node: 3, socket: "in" } } },
        { declaration: 1, configuration: { variable: { value: [0] } } },
        { declaration: 2, values: { a: { node: 1, socket: "value" }, b: { type: 0, value: [1] } } },
        { declaration: 3, configuration: { variables: { value: [0] } }, values: { "0": { node: 2, socket: "value" } }, flows: { out: { node: 5, socket: "in" } } },
        { declaration: 4, values: { a: { node: 1, socket: "value" }, b: { type: 0, value: [0] }, c: { type: 0, value: [0] } } },
        { declaration: 5, configuration: { pointer: { value: ["/nodes/0/translation"] }, type: { value: [1] } }, values: { value: { node: 4, socket: "value" } } },
    ],
};

/** A Babylon scene with a running render loop whose frames are rendered by hand (the loop itself renders nothing). */
function renderLoopSetup() {
    const renderer = new NullEngine();
    const scene = new Scene(renderer);
    new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    const box = MeshBuilder.CreateBox("box", {}, scene);
    const engine = new BasicBehaveEngine(60, new TestEventBus());
    const decorator = new BabylonDecorator(engine, { glTFNodes: [box], meshes: [box], materials: [], animations: [] }, scene);
    renderer.runRenderLoop(() => { /* frames are rendered by the test */ });
    const state = { ticks: 0, failFromTick: Infinity };
    engine.processNodeStarted = (node: BehaveEngineNode) => {
        if (node.name === "OnTick" && ++state.ticks >= state.failFromTick) throw new Error(`tick ${state.ticks} failed`);
    };
    const dispose = () => {
        renderer.stopRenderLoop();
        decorator.dispose(); engine.dispose(); scene.dispose(); renderer.dispose();
    };
    return { renderer, scene, box, engine, decorator, state, dispose };
}

test("with a running render loop the graph ticks once per rendered frame and its writes are drawn in that frame", async () => {
    const { renderer, scene, box, engine, state, dispose } = renderLoopSetup();
    try {
        engine.loadBehaveGraph(TRANSLATE_ON_TICK_GRAPH);
        expect(state.ticks).toBe(1);
        // no timer ticks between frames
        await wait(60);
        expect(state.ticks).toBe(1);
        for (let frame = 2; frame <= 4; frame++) {
            scene.render();
            expect(state.ticks).toBe(frame);
            expect(engine.getPathValue("/nodes/0/translation")).toEqual([frame, 0, 0]);
            // the hover pick earlier in the same frame already computed the box's world matrix: the tick's write
            // must still make it into the matrix the frame is drawn with, not last frame's translation
            expect(Math.abs(box.getWorldMatrix().getTranslation().x)).toBeCloseTo(frame);
        }
        // frames stop coming: the fallback timer takes over, then the regular timer at the engine fps
        renderer.stopRenderLoop();
        await wait(450);
        expect(state.ticks).toBeGreaterThan(6);
    } finally {
        dispose();
    }
});

test("a graph error in a frame tick goes to the execution error listener and does not escape scene.render()", () => {
    const { scene, engine, state, dispose } = renderLoopSetup();
    try {
        const errors: unknown[] = [];
        engine.setExecutionErrorListener(error => errors.push(error));
        state.failFromTick = 2;
        engine.loadBehaveGraph(ON_TICK_GRAPH);
        expect(() => scene.render()).not.toThrow();
        expect(errors).toHaveLength(1);
        expect((errors[0] as Error).message).toBe("tick 2 failed");
        // the failing tick stops the graph; rendering goes on
        expect(() => scene.render()).not.toThrow();
        expect(state.ticks).toBe(2);
    } finally {
        dispose();
    }
});

test("without an error listener a graph error in a frame tick is rethrown outside the frame", () => {
    const { scene, engine, state, dispose } = renderLoopSetup();
    const realSetTimeout = globalThis.setTimeout;
    const outsideFrame: Array<() => void> = [];
    const setTimeoutSpy = jest.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number) => {
        if (ms === undefined) { outsideFrame.push(callback); return 0; }
        return realSetTimeout(callback, ms);
    }) as unknown as typeof setTimeout);
    try {
        state.failFromTick = 2;
        engine.loadBehaveGraph(ON_TICK_GRAPH);
        expect(() => scene.render()).not.toThrow();
        expect(outsideFrame).toHaveLength(1);
        expect(() => outsideFrame[0]()).toThrow("tick 2 failed");
    } finally {
        setTimeoutSpy.mockRestore();
        dispose();
    }
});

test("switching the tick scheduler of a running graph keeps reporting errors to the listener", () => {
    const engine = new BasicBehaveEngine(60, new TestEventBus());
    try {
        const errors: unknown[] = [];
        engine.setExecutionErrorListener(error => errors.push(error));
        let ticks = 0;
        engine.processNodeStarted = (node: BehaveEngineNode) => {
            if (node.name === "OnTick" && ++ticks >= 2) throw new Error("tick failed");
        };
        engine.loadBehaveGraph(ON_TICK_GRAPH);
        const scheduled: Array<() => void> = [];
        engine.tickScheduler = { schedule: tick => scheduled.push(tick), cancel: () => undefined };
        expect(scheduled).toHaveLength(1);
        expect(() => scheduled[0]()).not.toThrow();
        expect(errors).toHaveLength(1);
        expect(ticks).toBe(2);
    } finally {
        engine.dispose();
    }
});
