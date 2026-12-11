import { AuthoredNode, AuthoredValue } from "../spec/AuthoredGraph";
import { EDGE_DATA, EDGE_FLOW, LayoutInput } from "./layoutCore";

// Rendered size of a full-detail node (AuthoringGraphNode + flowNodes.css), measured in the app.
// Nodes are not measured at load (they first mount as LOD boxes), so the layout predicts them.
// Height = header + padding + config section + every further section (+ its separator).
export const NODE_METRICS = {
    header: 42,
    padTop: 20,
    padBottom: 22,
    section: 33,
    row: 26.6,
    editor: 57,
    // each further row of a matrix editor (26px cell + 4px grid gap)
    matrixRow: 30,
    configField: 51,
    pointerField: 93,
    nodeIndexField: 71,
    variablesBase: 25,
    variablesPerItem: 26,
    monitor: 53,
    triggerPerParam: 57,
    triggerMin: 34,
    curve: 207,
    width: 250,
    pointerWidth: 400,
    eventWidth: 270,
    wideEditorWidth: 330,
    vec3EditorWidth: 280,
};

interface NodeBox { width: number, height: number, flowY: number, valueY: number }

type TypeTable = { signature?: string }[] | undefined;

const signatureOf = (value: AuthoredValue, types: TypeTable): string | undefined =>
    typeof value.type === "number" ? types?.[value.type]?.signature : undefined;

const MATRIX_ROWS: Record<string, number> = { float2x2: 2, float3x3: 3, float4x4: 4 };

// height of an unconnected input's inline editor; matrix editors render one row per matrix row
const editorHeight = (value: AuthoredValue, types: TypeTable): number => {
    const rows = MATRIX_ROWS[signatureOf(value, types) ?? ""] ?? 1;
    return NODE_METRICS.editor + (rows - 1) * NODE_METRICS.matrixRow;
};

const configHeight = (node: AuthoredNode): number => {
    const M = NODE_METRICS;
    let h = 0;
    for (const [key, cfg] of Object.entries(node.configuration ?? {})) {
        if (key === "pointer") { h += M.pointerField; } else if (key === "nodeIndex") { h += M.nodeIndexField; } else if (key === "variables") {
            const raw = (cfg as { value?: unknown[] }).value;
            const count = Array.isArray(raw) ? (typeof raw[0] === "string" && /[,[]/.test(raw[0]) ? raw[0].split(",").length : raw.length) : 0;
            h += M.variablesBase + M.variablesPerItem * Math.max(1, count);
        } else { h += M.configField; }
    }
    return h;
};

// extra section below the sockets (live monitors, manual trigger, easing curve)
const extraSectionHeight = (node: AuthoredNode, valueOutputs: number): number => {
    const M = NODE_METRICS;
    const op = node.op ?? "";
    const hasEvent = node.configuration?.event !== undefined;
    if (op === "event/send" && hasEvent) { return M.monitor; }
    if (op === "event/onSelect" || op === "event/onHoverIn" || op === "event/onHoverOut") { return M.monitor; }
    if (op === "event/receive" && hasEvent) { return Math.max(M.triggerMin, M.triggerPerParam * valueOutputs - 23); }
    if ((op === "variable/interpolate" || op === "pointer/interpolate")
        && node.values?.input?.p1 !== undefined && node.values.input.p1.node === undefined
        && node.values?.input?.p2 !== undefined && node.values.input.p2.node === undefined) {
        return M.curve;
    }
    return 0;
};

const boxOf = (node: AuthoredNode, types: TypeTable): NodeBox => {
    const M = NODE_METRICS;
    const op = node.op ?? "";
    const flowIn = node.flows?.input ? Object.keys(node.flows.input).length : 0;
    const flowOut = node.flows?.output ? Object.keys(node.flows.output).length : 0;
    const flowRows = Math.max(flowIn, flowOut);
    let width = op.startsWith("pointer/") ? M.pointerWidth : op.startsWith("event/") ? M.eventWidth : M.width;
    let inH = 0;
    for (const v of Object.values(node.values?.input ?? {})) {
        if (v.node !== undefined) { inH += M.row; continue; }
        inH += editorHeight(v, types);
        const sig = signatureOf(v, types);
        if (op.startsWith("event/")) { continue; }
        if (sig === "float4" || sig === "float4x4" || sig === "float3x3" || sig === "float2x2" || sig === "ref") {
            width = Math.max(width, M.wideEditorWidth);
        } else if (sig === "float3") { width = Math.max(width, M.vec3EditorWidth); }
    }
    const valueOutputs = node.values?.output ? Object.keys(node.values.output).length : 0;
    const valueH = Math.max(inH, valueOutputs * M.row);
    const cfgH = configHeight(node);
    const extraH = extraSectionHeight(node, valueOutputs);

    let y = M.header + M.padTop + (cfgH > 0 ? cfgH - 1 : 0);
    const flowY = y + M.section;
    if (flowRows > 0) { y += M.section + flowRows * M.row; }
    const valueY = y + M.section;
    if (valueH > 0) { y += M.section + valueH; }
    if (extraH > 0) { y += M.section + extraH; }
    return { width, height: y + M.padBottom, flowY, valueY };
};

const indexIn = (record: Record<string, unknown> | undefined, key: string | undefined): number => {
    if (!record || key === undefined) { return 0; }
    const i = Object.keys(record).indexOf(key);
    return i < 0 ? 0 : i;
};

// socket y of a value input, accounting for the inline editors of unconnected inputs above it
const valueInputY = (node: AuthoredNode, box: NodeBox, key: string, types: TypeTable): number => {
    let y = box.valueY;
    for (const [k, v] of Object.entries(node.values?.input ?? {})) {
        if (k === key) { break; }
        y += v.node === undefined ? editorHeight(v, types) : NODE_METRICS.row;
    }
    return y + NODE_METRICS.row / 2;
};

// `types` is the graph's type table, used to size inline value editors
export function buildLayoutInput(nodes: AuthoredNode[], types?: TypeTable): LayoutInput {
    const n = nodes.length;
    const index = new Map<string, number>();
    nodes.forEach((node, i) => { if (node.uid !== undefined) { index.set(String(node.uid), i); } });
    const width = new Float64Array(n), height = new Float64Array(n);
    const boxes: NodeBox[] = new Array(n);
    nodes.forEach((node, i) => { const b = boxOf(node, types); boxes[i] = b; width[i] = b.width; height[i] = b.height; });

    const src: number[] = [], dst: number[] = [], srcY: number[] = [], dstY: number[] = [], kind: number[] = [];
    const half = NODE_METRICS.row / 2;
    nodes.forEach((node, i) => {
        for (const [key, value] of Object.entries(node.values?.input ?? {})) {
            if (value.node === undefined) { continue; }
            const j = index.get(String(value.node));
            if (j === undefined) { continue; }
            src.push(j); dst.push(i); kind.push(EDGE_DATA);
            srcY.push(boxes[j].valueY + indexIn(nodes[j].values?.output, value.socket) * NODE_METRICS.row + half);
            dstY.push(valueInputY(node, boxes[i], key, types));
        }
        let k = 0;
        for (const flow of Object.values(node.flows?.output ?? {})) {
            const slot = k++;
            if (flow.node === undefined) { continue; }
            const j = index.get(String(flow.node));
            if (j === undefined) { continue; }
            src.push(i); dst.push(j); kind.push(EDGE_FLOW);
            srcY.push(boxes[i].flowY + slot * NODE_METRICS.row + half);
            dstY.push(boxes[j].flowY + indexIn(nodes[j].flows?.input, flow.socket) * NODE_METRICS.row + half);
        }
    });
    return {
        nodeCount: n,
        width, height,
        edgeSrc: Int32Array.from(src),
        edgeDst: Int32Array.from(dst),
        edgeSrcY: Float64Array.from(srcY),
        edgeDstY: Float64Array.from(dstY),
        edgeKind: Uint8Array.from(kind),
    };
}
