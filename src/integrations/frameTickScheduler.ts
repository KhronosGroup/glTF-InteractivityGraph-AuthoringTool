import { timeoutTickScheduler, type ITickScheduler } from "../BasicBehaveEngine/IBehaveEngine";

interface FrameTickHandle {
    timer?: unknown;
    run?: () => void;
}

/**
 * Ticks the graph once per rendered frame instead of on an independent timer, so content that follows the camera
 * (e.g. a HUD reading the activeCamera pointers) is in step with the frame instead of trailing it by up to a frame or
 * more (KHR_interactivity: at most one tick per rendered frame).
 *
 * The host calls frame() once per frame, after its camera update and before drawing. While frames come, each tick
 * waits for the next frame() (the engine fps then no longer caps the tick rate). A fallback timer keeps the graph
 * alive if frames stop (hidden tab, stopped loop), and without frames (headless use) ticks keep running on the
 * previous scheduler, a timer at the engine fps.
 */
export class FrameTickScheduler implements ITickScheduler {
    /** Frames count as running while the last one is at most this old; also the fallback delay when they stop. */
    static readonly fallbackMs = 250;

    private pendingTick: (() => void) | null = null;
    private lastFrameTime = -Infinity;

    constructor(private readonly fallback: ITickScheduler = timeoutTickScheduler) {}

    schedule = (tick: () => void, delayMs: number): FrameTickHandle => {
        if (performance.now() - this.lastFrameTime > FrameTickScheduler.fallbackMs) {
            return { timer: this.fallback.schedule(tick, delayMs) };
        }
        const handle: FrameTickHandle = {};
        const run = () => {
            if (this.pendingTick !== run) return;
            this.pendingTick = null;
            if (handle.timer !== undefined) this.fallback.cancel(handle.timer);
            tick();
        };
        this.pendingTick = run;
        handle.run = run;
        handle.timer = this.fallback.schedule(run, Math.max(delayMs, FrameTickScheduler.fallbackMs));
        return handle;
    };

    cancel = (handle: unknown): void => {
        const h = handle as FrameTickHandle;
        if (h.run !== undefined && this.pendingTick === h.run) this.pendingTick = null;
        if (h.timer !== undefined) this.fallback.cancel(h.timer);
    };

    /** Runs this frame's tick, if one is due. A graph error is rethrown outside the frame (like an error in a timer
     * tick) so it cannot break the host's render loop. */
    frame(): void {
        this.lastFrameTime = performance.now();
        try {
            this.pendingTick?.();
        } catch (error) {
            setTimeout(() => { throw error; });
        }
    }
}
