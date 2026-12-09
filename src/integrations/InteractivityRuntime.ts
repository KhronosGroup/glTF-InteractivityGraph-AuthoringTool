import type { Camera } from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BasicBehaveEngine } from "../BasicBehaveEngine/BasicBehaveEngine";
import { DOMEventBus } from "../BasicBehaveEngine/eventBuses/DOMEventBus";
import type { IEventBus } from "../BasicBehaveEngine/IBehaveEngine";
import { getCustomEventChannel, type IInteractivityGraph } from "../BasicBehaveEngine/types/InteractivityGraph";
import type { ThreeLoadedModel } from "./ThreeLoadedModel";
import { ThreeDecorator } from "../decorators/ThreeDecorator";
import { FrameTickScheduler } from "./frameTickScheduler";

export const INTERACTIVITY_RUNTIME = Symbol.for("three-gltf-interactivity/runtime");

export interface InteractivityRuntimeOptions {
    fps?: number;
    eventBus?: IEventBus | (() => IEventBus);
    manualAnimationUpdates?: boolean;
}

export class InteractivityRuntime {
    readonly engine: BasicBehaveEngine;
    readonly decorator: ThreeDecorator;
    readonly model: ThreeLoadedModel;

    private readonly frameTicks: FrameTickScheduler;
    private readonly cleanupCallbacks = new Set<() => void>();
    private disposed = false;

    constructor(model: ThreeLoadedModel, options: InteractivityRuntimeOptions = {}) {
        this.model = model;
        const eventBus = typeof options.eventBus === "function"
            ? options.eventBus()
            : options.eventBus ?? new DOMEventBus();
        this.engine = new BasicBehaveEngine(options.fps ?? 60, eventBus);
        this.decorator = new ThreeDecorator(this.engine, model);
        this.decorator.setManualAnimationUpdates(options.manualAnimationUpdates ?? false);
        this.frameTicks = new FrameTickScheduler(this.engine.tickScheduler);
        this.engine.tickScheduler = this.frameTicks;
    }

    get graph(): IInteractivityGraph | undefined {
        const interactivity = this.model.gltf.extensions?.KHR_interactivity;
        return interactivity?.graphs?.[interactivity.graph ?? 0];
    }

    start(graph: IInteractivityGraph | undefined = this.graph): boolean {
        if (!graph) return false;
        this.decorator.loadBehaveGraph(graph);
        return true;
    }

    setCamera(camera: Camera | null): void {
        this.decorator.setCamera(camera);
    }

    /** Dispatch an event declared by the active graph using its portable id. */
    sendEvent(id: string, values: Record<string, unknown> = {}): void {
        const events = this.graph?.events ?? [];
        const index = events.findIndex(event => event.id === id);
        if (index < 0) throw new Error(`Unknown interactivity event: ${id}`);
        this.engine.dispatchCustomEvent(getCustomEventChannel(events[index], index), values);
    }

    attachPointerEvents(domElement: HTMLElement): void {
        this.decorator.attachPointerEvents(domElement);
    }

    update(deltaSeconds: number): void {
        this.decorator.updateAnimations(deltaSeconds);
    }

    /** Call once per rendered frame, after the camera update and before drawing: the graph then ticks in step with
     * the frame (see FrameTickScheduler). Without these calls the graph ticks on a timer at the engine fps. */
    frame(): void {
        this.frameTicks.frame();
    }

    addCleanup(callback: () => void): () => void {
        this.cleanupCallbacks.add(callback);
        return () => this.cleanupCallbacks.delete(callback);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const callback of [...this.cleanupCallbacks]) callback();
        this.cleanupCallbacks.clear();
        this.decorator.dispose();
    }
}

type RuntimeHost = GLTF | ThreeLoadedModel;

export function attachInteractivityRuntime(host: RuntimeHost, runtime: InteractivityRuntime): void {
    Object.defineProperty(host, INTERACTIVITY_RUNTIME, {
        configurable: true,
        enumerable: false,
        value: runtime,
    });
}

export function getInteractivityRuntime(host: RuntimeHost | null | undefined): InteractivityRuntime | undefined {
    return host == null
        ? undefined
        : (host as RuntimeHost & { [INTERACTIVITY_RUNTIME]?: InteractivityRuntime })[INTERACTIVITY_RUNTIME];
}
