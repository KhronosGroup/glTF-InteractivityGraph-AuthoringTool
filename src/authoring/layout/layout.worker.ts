import { computeLayout, LayoutInput, LayoutOptions } from "./layoutCore";

interface LayoutRequest { id: number, input: LayoutInput, options?: LayoutOptions }

const ctx = self as unknown as { onmessage: ((ev: MessageEvent<LayoutRequest>) => void) | null, postMessage: (msg: unknown, transfer: Transferable[]) => void };

ctx.onmessage = (ev) => {
    const { id, input, options } = ev.data;
    try {
        const positions = computeLayout(input, options);
        ctx.postMessage({ id, positions }, [positions.buffer]);
    } catch (error) {
        ctx.postMessage({ id, error: String(error) }, []);
    }
};

export {};
