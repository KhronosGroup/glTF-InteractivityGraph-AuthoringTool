import { AuthoredNode } from "../spec/AuthoredGraph";
import { computeLayout, LayoutInput, LayoutOptions } from "./layoutCore";
import { buildLayoutInput } from "./layoutInput";
import { IInteractivityValueType } from "../../BasicBehaveEngine/types/InteractivityGraph";

// below this the layout takes a few ms, less than a worker round trip
const WORKER_MIN_NODES = 1500;

let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, { resolve: (p: Float64Array) => void, reject: (e: unknown) => void }>();

const getWorker = (): Worker | null => {
    if (worker !== undefined) { return worker; }
    try {
        worker = new Worker(new URL("./layout.worker.ts", import.meta.url));
        worker.onmessage = (ev: MessageEvent<{ id: number, positions?: Float64Array, error?: string }>) => {
            const job = pending.get(ev.data.id);
            if (!job) { return; }
            pending.delete(ev.data.id);
            if (ev.data.positions) { job.resolve(ev.data.positions); } else { job.reject(new Error(ev.data.error)); }
        };
        worker.onerror = (ev) => {
            pending.forEach((job) => job.reject(ev));
            pending.clear();
            worker?.terminate();
            worker = null;
        };
    } catch {
        worker = null;
    }
    return worker;
};

const runInWorker = (w: Worker, input: LayoutInput, options?: LayoutOptions): Promise<Float64Array> =>
    new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        w.postMessage({ id, input, options }, [
            input.width.buffer, input.height.buffer, input.edgeSrc.buffer, input.edgeDst.buffer,
            input.edgeSrcY.buffer, input.edgeDstY.buffer, input.edgeKind.buffer,
        ]);
    });

// Top-left canvas position per node, as [x0, y0, x1, y1, ...] in `nodes` order. Big graphs are
// laid out in a worker so the UI keeps painting; anything going wrong there falls back to sync.
export async function layoutAuthoredNodes(nodes: AuthoredNode[], types?: IInteractivityValueType[], options?: LayoutOptions): Promise<Float64Array> {
    const input = buildLayoutInput(nodes, types);
    const w = input.nodeCount >= WORKER_MIN_NODES && typeof Worker !== "undefined" ? getWorker() : null;
    if (w) {
        try {
            return await runInWorker(w, input, options);
        } catch {
            // the input buffers were transferred; rebuild them for the fallback
            return computeLayout(buildLayoutInput(nodes, types), options);
        }
    }
    return computeLayout(input, options);
}

export const needsAutoLayout = (nodes: AuthoredNode[]): boolean =>
    nodes.length > 0 && !nodes.some((n) => Number(n.metadata?.positionX ?? 0) !== 0 || Number(n.metadata?.positionY ?? 0) !== 0);
