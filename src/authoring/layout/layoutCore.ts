// Layered auto-layout for interactivity graphs (Sugiyama-style, in the spirit of ELK "layered").
// Pure and allocation-light (typed arrays only), so it runs unchanged on the main thread, in jest
// and in a worker. Pipeline:
//   1. flow DFS forest (back edges reversed = cycle breaking)
//   2. every pure data node is anchored to the earliest flow node that (transitively) consumes it
//   3. the flow forest is cut into blocks of bounded weight (one event chain, or a slice of a huge one)
//   4. per block: flow nodes layered by longest path, data nodes one layer left of their first
//      consumer, long edges split by shared dummies, port-aware barycenter ordering, then
//      y placement by iterated weighted isotonic regression (keeps order + spacing, straightens wires)
//   5. blocks are skyline-packed in reading order toward a target aspect ratio

export const EDGE_FLOW = 0;
export const EDGE_DATA = 1;

export interface LayoutInput {
    nodeCount: number;
    width: Float64Array;
    height: Float64Array;
    // flow edges: src = node whose output flow fires, dst = node it triggers;
    // data edges: src = producer, dst = consumer
    edgeSrc: Int32Array;
    edgeDst: Int32Array;
    // socket y offsets from the node's top edge
    edgeSrcY: Float64Array;
    edgeDstY: Float64Array;
    edgeKind: Uint8Array;
}

export interface LayoutOptions {
    // max block weight (flow node + its anchored data nodes) before a flow subtree is cut off
    blockWeight?: number;
    layerGap?: number;
    nodeGap?: number;
    dummyGap?: number;
    blockGap?: number;
    // target width / height of the packed canvas
    aspect?: number;
    orderSweeps?: number;
    placeRounds?: number;
    // a block with more layers than this is folded into stacked bands
    maxBandLayers?: number;
    bandGap?: number;
    // pack blocks in wiring order (default) instead of plain reading order
    connectedOrder?: boolean;
}

export interface LayoutStats {
    blocks: number;
    dummies: number;
    crossings: number;
    width: number;
    height: number;
    ms: Record<string, number>;
    blockOf?: Int32Array;
}

interface Csr { start: Int32Array, items: Int32Array }

function buildCsr(n: number, owner: Int32Array, include: Uint8Array): Csr {
    const start = new Int32Array(n + 1);
    const m = owner.length;
    for (let e = 0; e < m; e++) { if (include[e]) { start[owner[e] + 1]++; } }
    for (let i = 0; i < n; i++) { start[i + 1] += start[i]; }
    const fill = start.slice(0, n);
    const items = new Int32Array(start[n]);
    for (let e = 0; e < m; e++) { if (include[e]) { items[fill[owner[e]]++] = e; } }
    return { start, items };
}

// growable typed-array scratch, reused across blocks
class F64 { a = new Float64Array(64); n = 0;
    reset() { this.n = 0; }
    resize(k: number) { if (k > this.a.length) { const b = new Float64Array(Math.max(k, this.a.length * 2)); b.set(this.a); this.a = b; } this.n = k; }
    push(v: number) { if (this.n === this.a.length) { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
}
class I32 { a = new Int32Array(64); n = 0;
    reset() { this.n = 0; }
    push(v: number) { if (this.n === this.a.length) { const b = new Int32Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function computeLayout(input: LayoutInput, options: LayoutOptions = {}, stats?: LayoutStats): Float64Array {
    const blockWeight = options.blockWeight ?? 120;
    const layerGap = options.layerGap ?? 110;
    const nodeGap = options.nodeGap ?? 30;
    const dummyGap = options.dummyGap ?? 12;
    const blockGap = options.blockGap ?? 200;
    const aspect = options.aspect ?? 1.6;
    const orderSweeps = options.orderSweeps ?? 4;
    const placeRounds = options.placeRounds ?? 6;
    const maxBandLayers = options.maxBandLayers ?? 40;
    const bandGap = options.bandGap ?? 160;

    const n = input.nodeCount;
    const m = input.edgeSrc.length;
    const { edgeSrc, edgeDst, edgeSrcY, edgeDstY, edgeKind, width, height } = input;
    const out = new Float64Array(n * 2);
    const ms: Record<string, number> = {};
    let t = now();
    const lap = (name: string) => { const t2 = now(); ms[name] = (ms[name] ?? 0) + t2 - t; t = t2; };
    if (n === 0) { return out; }

    // ---- adjacency -------------------------------------------------------------------------
    const flowMask = new Uint8Array(m);
    const dataMask = new Uint8Array(m);
    for (let e = 0; e < m; e++) {
        const s = edgeSrc[e], d = edgeDst[e];
        if (s === d || s < 0 || d < 0 || s >= n || d >= n) { continue; }
        if (edgeKind[e] === EDGE_FLOW) { flowMask[e] = 1; } else { dataMask[e] = 1; }
    }
    const flowOut = buildCsr(n, edgeSrc, flowMask);
    const flowIn = buildCsr(n, edgeDst, flowMask);
    const dataOut = buildCsr(n, edgeSrc, dataMask);
    const dataIn = buildCsr(n, edgeDst, dataMask);
    // follow output flows top-to-bottom so the DFS (and thus initial order) matches socket order
    for (let v = 0; v < n; v++) {
        const s = flowOut.start[v], end = flowOut.start[v + 1];
        for (let i = s + 1; i < end; i++) {
            const e = flowOut.items[i];
            let j = i - 1;
            while (j >= s && edgeSrcY[flowOut.items[j]] > edgeSrcY[e]) { flowOut.items[j + 1] = flowOut.items[j]; j--; }
            flowOut.items[j + 1] = e;
        }
    }
    const isFlow = new Uint8Array(n);
    for (let v = 0; v < n; v++) {
        isFlow[v] = (flowOut.start[v + 1] > flowOut.start[v] || flowIn.start[v + 1] > flowIn.start[v]) ? 1 : 0;
    }
    lap("adjacency");

    // ---- 1. flow DFS forest, cycle breaking ------------------------------------------------
    const pre = new Int32Array(n).fill(-1);
    const parent = new Int32Array(n).fill(-1);
    const reversed = new Uint8Array(m);
    const preorder = new Int32Array(n);
    let preCount = 0;
    {
        const onStack = new Uint8Array(n);
        const stackNode = new Int32Array(n);
        const stackPtr = new Int32Array(n);
        const dfs = (root: number) => {
            let sp = 0;
            stackNode[0] = root; stackPtr[0] = flowOut.start[root];
            pre[root] = preCount; preorder[preCount++] = root; onStack[root] = 1;
            while (sp >= 0) {
                const v = stackNode[sp];
                if (stackPtr[sp] < flowOut.start[v + 1]) {
                    const e = flowOut.items[stackPtr[sp]++];
                    const w = edgeDst[e];
                    if (pre[w] === -1) {
                        parent[w] = v; pre[w] = preCount; preorder[preCount++] = w; onStack[w] = 1;
                        sp++; stackNode[sp] = w; stackPtr[sp] = flowOut.start[w];
                    } else if (onStack[w]) {
                        reversed[e] = 1;
                    }
                } else {
                    onStack[v] = 0; sp--;
                }
            }
        };
        for (let v = 0; v < n; v++) { if (isFlow[v] && flowIn.start[v + 1] === flowIn.start[v]) { dfs(v); } }
        for (let v = 0; v < n; v++) { if (isFlow[v] && pre[v] === -1) { dfs(v); } }
    }
    const flowCount = preCount;
    lap("dfs");

    // ---- 2. anchor data nodes; consumer-first order of data nodes --------------------------
    // anchor: -2 unvisited, -3 in progress, -1 none (island), else the flow node it is laid out by
    const anchor = new Int32Array(n).fill(-2);
    for (let v = 0; v < n; v++) { if (isFlow[v]) { anchor[v] = v; } }
    const dataOrder = new Int32Array(n - flowCount); // post-order = consumers before producers
    let dataCount = 0;
    {
        const stackNode = new Int32Array(n);
        const stackPtr = new Int32Array(n);
        for (let r = 0; r < n; r++) {
            if (anchor[r] !== -2) { continue; }
            let sp = 0;
            stackNode[0] = r; stackPtr[0] = dataOut.start[r]; anchor[r] = -3;
            while (sp >= 0) {
                const v = stackNode[sp];
                if (stackPtr[sp] < dataOut.start[v + 1]) {
                    const c = edgeDst[dataOut.items[stackPtr[sp]++]];
                    if (anchor[c] === -2) {
                        anchor[c] = -3; sp++; stackNode[sp] = c; stackPtr[sp] = dataOut.start[c];
                    }
                } else {
                    let best = -1;
                    for (let i = dataOut.start[v]; i < dataOut.start[v + 1]; i++) {
                        const a = anchor[edgeDst[dataOut.items[i]]];
                        if (a >= 0 && (best === -1 || pre[a] < pre[best])) { best = a; }
                    }
                    anchor[v] = best;
                    dataOrder[dataCount++] = v;
                    sp--;
                }
            }
        }
    }
    lap("anchor");

    // ---- 3. cut the flow forest into blocks ------------------------------------------------
    const weight = new Float64Array(n);
    for (let v = 0; v < n; v++) { if (isFlow[v]) { weight[v] += 1; } else if (anchor[v] >= 0) { weight[anchor[v]] += 1; } }
    const childStart = new Int32Array(n + 1);
    for (let i = 0; i < flowCount; i++) { const p = parent[preorder[i]]; if (p >= 0) { childStart[p + 1]++; } }
    for (let i = 0; i < n; i++) { childStart[i + 1] += childStart[i]; }
    const children = new Int32Array(childStart[n]);
    {
        const fill = childStart.slice(0, n);
        for (let i = 0; i < flowCount; i++) { const v = preorder[i]; const p = parent[v]; if (p >= 0) { children[fill[p]++] = v; } }
    }
    const blockRoot = new Uint8Array(n);
    {
        const acc = new Float64Array(n);
        const tmp: number[] = [];
        for (let i = flowCount - 1; i >= 0; i--) {
            const v = preorder[i];
            let sum = weight[v];
            for (let c = childStart[v]; c < childStart[v + 1]; c++) { sum += acc[children[c]]; }
            if (sum > blockWeight) {
                tmp.length = 0;
                for (let c = childStart[v]; c < childStart[v + 1]; c++) { tmp.push(children[c]); }
                tmp.sort((a, b) => acc[b] - acc[a]);
                for (let k = 0; k < tmp.length && sum > blockWeight; k++) {
                    blockRoot[tmp[k]] = 1;
                    sum -= acc[tmp[k]];
                }
            }
            acc[v] = sum;
            if (parent[v] < 0) { blockRoot[v] = 1; }
        }
    }
    const blk = new Int32Array(n).fill(-1);
    let blockCount = 0;
    for (let i = 0; i < flowCount; i++) {
        const v = preorder[i];
        blk[v] = blockRoot[v] ? blockCount++ : blk[parent[v]];
    }
    // a shared data node goes to the block holding most of its consumers (consumer-first order, so
    // their blocks are known); its anchor becomes the earliest consumer anchor inside that block
    {
        const votes = new Int32Array(blockCount);
        const touched: number[] = [];
        for (let i = 0; i < dataCount; i++) {
            const v = dataOrder[i];
            if (anchor[v] < 0) { continue; }
            touched.length = 0;
            let bestB = blk[anchor[v]], bestVotes = 0;
            for (let k = dataOut.start[v]; k < dataOut.start[v + 1]; k++) {
                const cb = blk[edgeDst[dataOut.items[k]]];
                if (cb < 0) { continue; }
                if (votes[cb]++ === 0) { touched.push(cb); }
            }
            bestVotes = votes[bestB];
            for (const cb of touched) { if (votes[cb] > bestVotes) { bestVotes = votes[cb]; bestB = cb; } }
            for (const cb of touched) { votes[cb] = 0; }
            blk[v] = bestB;
            let a = -1;
            for (let k = dataOut.start[v]; k < dataOut.start[v + 1]; k++) {
                const c = edgeDst[dataOut.items[k]];
                if (blk[c] !== bestB || anchor[c] < 0) { continue; }
                if (a === -1 || pre[anchor[c]] < pre[a]) { a = anchor[c]; }
            }
            anchor[v] = a;
        }
    }
    // islands: data-only components, one block each
    {
        const uf = new Int32Array(n);
        for (let v = 0; v < n; v++) { uf[v] = v; }
        const find = (x: number) => { while (uf[x] !== x) { uf[x] = uf[uf[x]]; x = uf[x]; } return x; };
        for (let e = 0; e < m; e++) {
            if (!dataMask[e]) { continue; }
            const a = edgeSrc[e], b = edgeDst[e];
            if (blk[a] === -1 && blk[b] === -1) { uf[find(a)] = find(b); }
        }
        const rootBlock = new Int32Array(n).fill(-1);
        for (let v = 0; v < n; v++) {
            if (blk[v] !== -1) { continue; }
            const r = find(v);
            if (rootBlock[r] === -1) { rootBlock[r] = blockCount++; }
            blk[v] = rootBlock[r];
        }
    }
    // members per block: flow nodes in preorder, then data nodes consumer-first
    const memberStart = new Int32Array(blockCount + 1);
    for (let v = 0; v < n; v++) { memberStart[blk[v] + 1]++; }
    for (let b = 0; b < blockCount; b++) { memberStart[b + 1] += memberStart[b]; }
    const members = new Int32Array(n);
    {
        const fill = memberStart.slice(0, blockCount);
        for (let i = 0; i < flowCount; i++) { const v = preorder[i]; members[fill[blk[v]]++] = v; }
        for (let i = 0; i < dataCount; i++) { const v = dataOrder[i]; members[fill[blk[v]]++] = v; }
    }
    lap("blocks");

    // ---- 4. per-block layered layout -------------------------------------------------------
    const layer = new Int32Array(n);
    const local = new Int32Array(n).fill(-1);
    const blockW = new Float64Array(blockCount);
    const blockH = new Float64Array(blockCount);
    // block-local scratch (real nodes first, then dummies)
    const lLayer = new I32(), lGlobal = new I32(), lKey = new F64(), lH = new F64(), lW = new F64(), lY = new F64();
    const sU = new I32(), sV = new I32(), sUY = new F64(), sVY = new F64(), sW = new F64();
    const groupE: number[] = [];
    const indeg = new Int32Array(n);
    const queue = new Int32Array(n);
    const placedMark = new Int32Array(n);
    let totalDummies = 0;
    let totalCrossings = 0;

    for (let b = 0; b < blockCount; b++) {
        const mStart = memberStart[b], mEnd = memberStart[b + 1];
        const count = mEnd - mStart;
        lLayer.reset(); lGlobal.reset(); lKey.reset(); lH.reset(); lW.reset(); lY.reset();
        sU.reset(); sV.reset(); sUY.reset(); sVY.reset(); sW.reset();
        for (let i = mStart; i < mEnd; i++) { local[members[i]] = i - mStart; }
        const hasFlow = isFlow[members[mStart]] === 1;

        // layering
        if (hasFlow) {
            let qh = 0, qt = 0;
            for (let i = mStart; i < mEnd; i++) {
                const v = members[i];
                if (!isFlow[v]) { break; }
                layer[v] = 0; indeg[v] = 0;
            }
            for (let i = mStart; i < mEnd; i++) {
                const v = members[i];
                if (!isFlow[v]) { break; }
                for (let k = flowOut.start[v]; k < flowOut.start[v + 1]; k++) {
                    const e = flowOut.items[k]; const w = edgeDst[e];
                    if (blk[w] !== b) { continue; }
                    indeg[reversed[e] ? v : w]++;
                }
            }
            for (let i = mStart; i < mEnd; i++) { const v = members[i]; if (!isFlow[v]) { break; } if (indeg[v] === 0) { queue[qt++] = v; } }
            while (qh < qt) {
                const v = queue[qh++];
                // outgoing in the acyclic orientation: forward non-reversed out edges + reversed in edges
                for (let k = flowOut.start[v]; k < flowOut.start[v + 1]; k++) {
                    const e = flowOut.items[k]; const w = edgeDst[e];
                    if (reversed[e] || blk[w] !== b) { continue; }
                    if (layer[w] < layer[v] + 1) { layer[w] = layer[v] + 1; }
                    if (--indeg[w] === 0) { queue[qt++] = w; }
                }
                for (let k = flowIn.start[v]; k < flowIn.start[v + 1]; k++) {
                    const e = flowIn.items[k]; const w = edgeSrc[e];
                    if (!reversed[e] || blk[w] !== b) { continue; }
                    if (layer[w] < layer[v] + 1) { layer[w] = layer[v] + 1; }
                    if (--indeg[w] === 0) { queue[qt++] = w; }
                }
            }
            // data members are consumer-first: each goes one layer left of its leftmost in-block consumer
            for (let i = mStart; i < mEnd; i++) {
                const v = members[i];
                if (isFlow[v]) { continue; }
                let l = 1 << 30;
                for (let k = dataOut.start[v]; k < dataOut.start[v + 1]; k++) {
                    const c = edgeDst[dataOut.items[k]];
                    if (blk[c] === b && (isFlow[c] || placedMark[c] === b + 1)) {
                        if (layer[c] - 1 < l) { l = layer[c] - 1; }
                    }
                }
                layer[v] = l === 1 << 30 ? 0 : l;
                placedMark[v] = b + 1;
            }
        } else {
            // data-only island: longest path from producers (members are consumer-first, walk back)
            for (let i = mEnd - 1; i >= mStart; i--) {
                const v = members[i];
                let l = 0;
                for (let k = dataIn.start[v]; k < dataIn.start[v + 1]; k++) {
                    const p = edgeSrc[dataIn.items[k]];
                    if (blk[p] === b && placedMark[p] === b + 1 && layer[p] + 1 > l) { l = layer[p] + 1; }
                }
                layer[v] = l;
                placedMark[v] = b + 1;
            }
        }
        let minL = 1 << 30, maxL = -(1 << 30);
        for (let i = mStart; i < mEnd; i++) { const l = layer[members[i]]; if (l < minL) { minL = l; } if (l > maxL) { maxL = l; } }
        const layerCount = maxL - minL + 1;
        for (let i = mStart; i < mEnd; i++) {
            const v = members[i];
            layer[v] -= minL;
            lLayer.push(layer[v]); lGlobal.push(v); lH.push(height[v]); lW.push(width[v]);
            const a = isFlow[v] ? v : anchor[v];
            lKey.push(a >= 0 ? pre[a] : v);
        }

        // segments between adjacent layers; long edges share a dummy chain per source socket
        const addSeg = (u: number, v: number, uy: number, vy: number, w: number) => {
            sU.push(u); sV.push(v); sUY.push(uy); sVY.push(vy); sW.push(w);
        };
        const addDummy = (l: number, key: number): number => {
            lLayer.push(l); lGlobal.push(-1); lH.push(0); lW.push(0); lKey.push(key);
            return lLayer.n - 1;
        };
        for (let i = mStart; i < mEnd; i++) {
            const a = members[i];
            const la = layer[a];
            groupE.length = 0;
            // all edges touching a whose other end is in a higher layer: a is the left end
            const visit = (csr: Csr, aIsSrc: boolean) => {
                for (let k = csr.start[a]; k < csr.start[a + 1]; k++) {
                    const e = csr.items[k];
                    const o = aIsSrc ? edgeDst[e] : edgeSrc[e];
                    if (blk[o] !== b || layer[o] <= la) { continue; }
                    groupE.push(aIsSrc ? e : ~e);
                }
            };
            visit(flowOut, true); visit(dataOut, true); visit(flowIn, false); visit(dataIn, false);
            if (groupE.length === 0) { continue; }
            const portOf = (x: number) => (x >= 0 ? edgeSrcY[x] : edgeDstY[~x]);
            const otherOf = (x: number) => (x >= 0 ? edgeDst[x] : edgeSrc[~x]);
            const otherPortOf = (x: number) => (x >= 0 ? edgeDstY[x] : edgeSrcY[~x]);
            groupE.sort((x, y) => (portOf(x) - portOf(y)) || (layer[otherOf(x)] - layer[otherOf(y)]));
            let g = 0;
            while (g < groupE.length) {
                const py = portOf(groupE[g]);
                let gEnd = g;
                while (gEnd < groupE.length && portOf(groupE[gEnd]) === py) { gEnd++; }
                const isFlowGroup = edgeKind[groupE[g] >= 0 ? groupE[g] : ~groupE[g]] === EDGE_FLOW;
                const fw = isFlowGroup ? 3 : 1;
                // chain of dummies from layer la+1 up to (furthest target layer - 1)
                let prev = local[a], prevY = py, prevLayer = la;
                for (let k = g; k < gEnd; k++) {
                    const x = groupE[k];
                    const o = otherOf(x);
                    const lo = layer[o];
                    while (prevLayer < lo - 1) {
                        const d = addDummy(prevLayer + 1, lKey.a[local[a]]);
                        addSeg(prev, d, prevY, 0, (prev >= count ? 8 : 2) * fw);
                        prev = d; prevY = 0; prevLayer++;
                    }
                    addSeg(prev, local[o], prevY, otherPortOf(x), (prev >= count ? 2 : 1) * fw);
                }
                g = gEnd;
            }
        }
        const L = lLayer.n;
        const S = sU.n;
        totalDummies += L - count;

        // ordering: layers as index lists, pos = index within layer
        const layerStart = new Int32Array(layerCount + 1);
        for (let i = 0; i < L; i++) { layerStart[lLayer.a[i] + 1]++; }
        for (let l = 0; l < layerCount; l++) { layerStart[l + 1] += layerStart[l]; }
        const slots = new Int32Array(L);
        {
            const fill = layerStart.slice(0, layerCount);
            for (let i = 0; i < L; i++) { slots[fill[lLayer.a[i]]++] = i; }
        }
        const keyArr = lKey.a;
        for (let l = 0; l < layerCount; l++) {
            const part = Array.from(slots.subarray(layerStart[l], layerStart[l + 1]));
            part.sort((x, y) => (keyArr[x] - keyArr[y]) || (x - y));
            slots.set(part, layerStart[l]);
        }
        const pos = new Int32Array(L);
        const refreshPos = () => { for (let l = 0; l < layerCount; l++) { for (let i = layerStart[l]; i < layerStart[l + 1]; i++) { pos[slots[i]] = i - layerStart[l]; } } };
        refreshPos();
        // segment CSR by lower (V) and upper (U) end
        const byV = buildCsr(L, sV.a.subarray(0, S) as Int32Array, new Uint8Array(S).fill(1));
        const byU = buildCsr(L, sU.a.subarray(0, S) as Int32Array, new Uint8Array(S).fill(1));
        const frac = (node: number, y: number) => (node >= count ? 0.5 : Math.min(1, Math.max(0, y / Math.max(1, lH.a[node]))));
        const bary = new Float64Array(L);

        // crossings between layer l and l+1 (segments always point from l to l+1)
        const segOfLayer = new Int32Array(S);
        const segLayerStart = new Int32Array(layerCount + 1);
        for (let s = 0; s < S; s++) { segLayerStart[lLayer.a[sU.a[s]] + 1]++; }
        for (let l = 0; l < layerCount; l++) { segLayerStart[l + 1] += segLayerStart[l]; }
        {
            const fill = segLayerStart.slice(0, layerCount);
            for (let s = 0; s < S; s++) { segOfLayer[fill[lLayer.a[sU.a[s]]]++] = s; }
        }
        const keyA = new Float64Array(S), keyB = new Float64Array(S), tmpB = new Float64Array(S);
        const countCrossings = (): number => {
            let total = 0;
            for (let l = 0; l + 1 < layerCount; l++) {
                const s0 = segLayerStart[l], s1 = segLayerStart[l + 1];
                const k = s1 - s0;
                if (k < 2) { continue; }
                const idx = Array.from(segOfLayer.subarray(s0, s1));
                for (const s of idx) { keyA[s] = pos[sU.a[s]] + frac(sU.a[s], sUY.a[s]); keyB[s] = pos[sV.a[s]] + frac(sV.a[s], sVY.a[s]); }
                idx.sort((x, y) => (keyA[x] - keyA[y]) || (keyB[x] - keyB[y]));
                for (let i = 0; i < k; i++) { tmpB[i] = keyB[idx[i]]; }
                total += countInversions(tmpB, k);
            }
            return total;
        };
        let best = countCrossings();
        let bestSlots = slots.slice();
        const sweepLayer = (l: number, csr: Csr, down: boolean) => {
            const s0 = layerStart[l], s1 = layerStart[l + 1];
            for (let i = s0; i < s1; i++) {
                const v = slots[i];
                let sum = 0, wsum = 0;
                for (let k = csr.start[v]; k < csr.start[v + 1]; k++) {
                    const s = csr.items[k];
                    const o = down ? sU.a[s] : sV.a[s];
                    const oy = down ? sUY.a[s] : sVY.a[s];
                    sum += pos[o] + frac(o, oy); wsum++;
                }
                bary[v] = wsum > 0 ? sum / wsum : pos[v] + 0.5;
            }
            const part = Array.from(slots.subarray(s0, s1));
            part.sort((x, y) => bary[x] - bary[y]);
            slots.set(part, s0);
            for (let i = s0; i < s1; i++) { pos[slots[i]] = i - s0; }
        };
        if (S > 0 && layerCount > 1) {
            for (let it = 0; it < orderSweeps; it++) {
                for (let l = 1; l < layerCount; l++) { sweepLayer(l, byV, true); }
                let c = countCrossings();
                if (c < best) { best = c; bestSlots = slots.slice(); }
                for (let l = layerCount - 2; l >= 0; l--) { sweepLayer(l, byU, false); }
                c = countCrossings();
                if (c < best) { best = c; bestSlots = slots.slice(); }
                if (best === 0) { break; }
            }
            slots.set(bestSlots);
            refreshPos();
        }
        totalCrossings += best;

        // y placement: start stacked, then align each layer to its neighbours with order + spacing kept
        lY.resize(L);
        for (let l = 0; l < layerCount; l++) {
            let y = 0;
            for (let i = layerStart[l]; i < layerStart[l + 1]; i++) {
                const v = slots[i];
                if (i > layerStart[l]) { y += gapBetween(slots[i - 1], v, count, nodeGap, dummyGap); }
                lY.a[v] = y; y += lH.a[v];
            }
        }
        const desired = new Float64Array(L), dw = new Float64Array(L);
        const placeLayer = (l: number, useUp: boolean, useDown: boolean) => {
            const s0 = layerStart[l], s1 = layerStart[l + 1];
            for (let i = s0; i < s1; i++) {
                const v = slots[i];
                let sum = 0, wsum = 0;
                if (useUp) {
                    for (let k = byV.start[v]; k < byV.start[v + 1]; k++) {
                        const s = byV.items[k]; const w = sW.a[s];
                        sum += w * (lY.a[sU.a[s]] + sUY.a[s] - sVY.a[s]); wsum += w;
                    }
                }
                if (useDown) {
                    for (let k = byU.start[v]; k < byU.start[v + 1]; k++) {
                        const s = byU.items[k]; const w = sW.a[s];
                        sum += w * (lY.a[sV.a[s]] + sVY.a[s] - sUY.a[s]); wsum += w;
                    }
                }
                if (wsum > 0) { desired[v] = sum / wsum; dw[v] = wsum; } else { desired[v] = lY.a[v]; dw[v] = 1e-3; }
            }
            isotonicPlace(slots, s0, s1, desired, dw, lH.a, lY.a, count, nodeGap, dummyGap);
        };
        for (let r = 0; r < placeRounds; r++) {
            for (let l = 1; l < layerCount; l++) { placeLayer(l, true, false); }
            for (let l = layerCount - 2; l >= 0; l--) { placeLayer(l, false, true); }
        }
        for (let l = 0; l < layerCount; l++) { placeLayer(l, true, true); }

        // x per layer, then normalise the block to its own origin (real nodes only)
        const layerMaxW = new Float64Array(layerCount);
        for (let i = 0; i < count; i++) { const l = lLayer.a[i]; if (lW.a[i] > layerMaxW[l]) { layerMaxW[l] = lW.a[i]; } }
        const layerWidth = (l: number) => layerMaxW[l];
        const layerX = new Float64Array(layerCount + 1);
        let x = 0;
        for (let l = 0; l < layerCount; l++) { layerX[l] = x; x += layerMaxW[l] + layerGap; }
        layerX[layerCount] = x;
        // fold very long blocks (e.g. a 500-step data chain) into stacked bands of consecutive layers
        const bands = Math.max(1, Math.round(layerCount / maxBandLayers));
        const bandSize = Math.ceil(layerCount / bands);
        const bandMin = new Float64Array(bands).fill(Infinity), bandMax = new Float64Array(bands).fill(-Infinity);
        for (let i = 0; i < count; i++) {
            const k = Math.floor(lLayer.a[i] / bandSize);
            if (lY.a[i] < bandMin[k]) { bandMin[k] = lY.a[i]; }
            if (lY.a[i] + lH.a[i] > bandMax[k]) { bandMax[k] = lY.a[i] + lH.a[i]; }
        }
        const bandOff = new Float64Array(bands);
        let bh = 0, bw = 0;
        for (let k = 0; k < bands; k++) {
            if (bandMin[k] === Infinity) { bandMin[k] = 0; bandMax[k] = 0; }
            bandOff[k] = bh;
            bh += bandMax[k] - bandMin[k] + (k + 1 < bands ? bandGap : 0);
            const lastLayer = Math.min(layerCount, (k + 1) * bandSize) - 1;
            const w = layerX[lastLayer] + layerWidth(lastLayer) - layerX[k * bandSize];
            if (w > bw) { bw = w; }
        }
        for (let i = 0; i < count; i++) {
            const v = lGlobal.a[i];
            const l = lLayer.a[i];
            const k = Math.floor(l / bandSize);
            out[2 * v] = layerX[l] - layerX[k * bandSize];
            out[2 * v + 1] = lY.a[i] - bandMin[k] + bandOff[k];
        }
        blockW[b] = bw;
        blockH[b] = bh;
        for (let i = mStart; i < mEnd; i++) { local[members[i]] = -1; }
    }
    lap("layout");

    // ---- 5. order blocks so blocks wired to each other pack near each other, then skyline-pack
    const blockOrder = options.connectedOrder === false ? Int32Array.from({ length: blockCount }, (_, i) => i) : orderBlocks(blockCount, blk, edgeSrc, edgeDst, edgeKind, flowMask, dataMask);
    // oversized blocks go first: packed last they leave a canvas-wide empty strip beside them
    {
        let area = 0;
        for (let b = 0; b < blockCount; b++) { area += blockW[b] * blockH[b]; }
        const big = (b: number) => blockW[b] * blockH[b] > area * 0.05;
        const sorted = [...Array.from(blockOrder).filter(big), ...Array.from(blockOrder).filter((b) => !big(b))];
        blockOrder.set(sorted);
    }
    lap("order");
    {
        let area = 0, maxW = 0;
        for (let b = 0; b < blockCount; b++) { area += (blockW[b] + blockGap) * (blockH[b] + blockGap); if (blockW[b] > maxW) { maxW = blockW[b]; } }
        const limit = Math.max(maxW + blockGap, Math.sqrt(area * aspect));
        // skyline: segments sorted by x, each [x, x + w) at height y
        let segX = [0], segW = [limit], segY = [0];
        const bx = new Float64Array(blockCount), by = new Float64Array(blockCount);
        let canvasH = 0;
        for (let oi = 0; oi < blockCount; oi++) {
            const b = blockOrder[oi];
            const w = blockW[b] + blockGap, h = blockH[b] + blockGap;
            let bestY = Infinity, bestX = 0, bestI = -1;
            for (let i = 0; i < segX.length; i++) {
                const x0 = segX[i];
                if (x0 + w > limit + 1e-6) { break; }
                let top = 0, j = i, reach = x0;
                while (reach < x0 + w - 1e-6 && j < segX.length) { if (segY[j] > top) { top = segY[j]; } reach = segX[j] + segW[j]; j++; }
                if (top < bestY - 1e-6) { bestY = top; bestX = x0; bestI = i; }
            }
            if (bestI < 0) { bestY = canvasH; bestX = 0; bestI = 0; }
            bx[b] = bestX; by[b] = bestY;
            if (bestY + h > canvasH) { canvasH = bestY + h; }
            // splice [bestX, bestX + w) at bestY + h into the skyline
            const nx: number[] = [], nw: number[] = [], ny: number[] = [];
            const end = bestX + w;
            let inserted = false;
            for (let i = 0; i < segX.length; i++) {
                const s0 = segX[i], s1 = segX[i] + segW[i];
                if (s1 <= bestX || s0 >= end) {
                    if (s0 >= end && !inserted) { nx.push(bestX); nw.push(w); ny.push(bestY + h); inserted = true; }
                    nx.push(s0); nw.push(segW[i]); ny.push(segY[i]);
                    continue;
                }
                if (s0 < bestX) { nx.push(s0); nw.push(bestX - s0); ny.push(segY[i]); }
                if (!inserted) { nx.push(bestX); nw.push(w); ny.push(bestY + h); inserted = true; }
                if (s1 > end) { nx.push(end); nw.push(s1 - end); ny.push(segY[i]); }
            }
            if (!inserted) { nx.push(bestX); nw.push(w); ny.push(bestY + h); }
            // merge equal-height neighbours
            segX = []; segW = []; segY = [];
            for (let i = 0; i < nx.length; i++) {
                const k = segX.length - 1;
                if (k >= 0 && segY[k] === ny[i]) { segW[k] += nw[i]; } else { segX.push(nx[i]); segW.push(nw[i]); segY.push(ny[i]); }
            }
        }
        for (let b = 0; b < blockCount; b++) {
            for (let i = memberStart[b]; i < memberStart[b + 1]; i++) {
                const v = members[i];
                out[2 * v] += bx[b];
                out[2 * v + 1] += by[b];
            }
        }
        if (stats) { stats.width = limit; stats.height = canvasH; }
    }
    lap("pack");

    if (stats) {
        stats.blocks = blockCount;
        stats.dummies = totalDummies;
        stats.crossings = totalCrossings;
        stats.ms = ms;
        stats.blockOf = blk;
    }
    return out;
}

function gapBetween(a: number, b: number, realCount: number, nodeGap: number, dummyGap: number): number {
    return a < realCount && b < realCount ? nodeGap : dummyGap;
}

// Weighted isotonic regression with spacing (pool adjacent violators): places the layer's nodes in
// their fixed order, each at least gap apart, minimising sum w_i * (y_i - desired_i)^2. Exact, O(k).
let pavBuf = { mean: new Float64Array(0), w: new Float64Array(0), start: new Int32Array(0), off: new Float64Array(0) };
function isotonicPlace(slots: Int32Array, s0: number, s1: number, desired: Float64Array, weight: Float64Array,
                       h: Float64Array, y: Float64Array, realCount: number, nodeGap: number, dummyGap: number) {
    const k = s1 - s0;
    if (k === 0) { return; }
    if (pavBuf.mean.length < k) {
        const size = Math.max(k, pavBuf.mean.length * 2);
        pavBuf = { mean: new Float64Array(size), w: new Float64Array(size), start: new Int32Array(size), off: new Float64Array(size) };
    }
    const { mean, w, start, off } = pavBuf;
    let o = 0;
    let top = -1;
    for (let i = 0; i < k; i++) {
        const v = slots[s0 + i];
        if (i > 0) { const u = slots[s0 + i - 1]; o += h[u] + gapBetween(u, v, realCount, nodeGap, dummyGap); }
        off[i] = o;
        top++;
        mean[top] = desired[v] - o; w[top] = weight[v]; start[top] = i;
        while (top > 0 && mean[top - 1] > mean[top]) {
            const nw = w[top - 1] + w[top];
            mean[top - 1] = (mean[top - 1] * w[top - 1] + mean[top] * w[top]) / nw;
            w[top - 1] = nw;
            top--;
        }
    }
    for (let bi = 0; bi <= top; bi++) {
        const end = bi < top ? start[bi + 1] : k;
        for (let i = start[bi]; i < end; i++) { y[slots[s0 + i]] = mean[bi] + off[i]; }
    }
}

// number of strict inversions in a[0..k) (merge sort; sorts a as a side effect)
let invTmp = new Float64Array(0);
function countInversions(a: Float64Array, k: number): number {
    if (invTmp.length < k) { invTmp = new Float64Array(Math.max(k, invTmp.length * 2)); }
    let count = 0;
    let src = a, dst = invTmp;
    for (let width = 1; width < k; width *= 2) {
        for (let lo = 0; lo < k; lo += 2 * width) {
            const mid = Math.min(lo + width, k), hi = Math.min(lo + 2 * width, k);
            let i = lo, j = mid, t = lo;
            while (i < mid && j < hi) {
                if (src[j] < src[i]) { dst[t++] = src[j++]; count += mid - i; } else { dst[t++] = src[i++]; }
            }
            while (i < mid) { dst[t++] = src[i++]; }
            while (j < hi) { dst[t++] = src[j++]; }
        }
        const swap = src; src = dst; dst = swap;
    }
    return count;
}

// Greedy block sequence: always continue with the unplaced block most strongly wired to the blocks
// placed so far (flow links weigh more than shared data), falling back to reading order.
function orderBlocks(blockCount: number, blk: Int32Array, edgeSrc: Int32Array, edgeDst: Int32Array, edgeKind: Uint8Array,
                     flowMask: Uint8Array, dataMask: Uint8Array): Int32Array {
    const m = edgeSrc.length;
    const deg = new Int32Array(blockCount + 1);
    for (let e = 0; e < m; e++) {
        if (!flowMask[e] && !dataMask[e]) { continue; }
        const a = blk[edgeSrc[e]], b = blk[edgeDst[e]];
        if (a !== b) { deg[a + 1]++; deg[b + 1]++; }
    }
    for (let i = 0; i < blockCount; i++) { deg[i + 1] += deg[i]; }
    const nb = new Int32Array(deg[blockCount]), nw = new Float64Array(deg[blockCount]);
    {
        const fill = deg.slice(0, blockCount);
        for (let e = 0; e < m; e++) {
            if (!flowMask[e] && !dataMask[e]) { continue; }
            const a = blk[edgeSrc[e]], b = blk[edgeDst[e]];
            if (a === b) { continue; }
            const w = edgeKind[e] === EDGE_FLOW ? 4 : 1;
            nb[fill[a]] = b; nw[fill[a]++] = w;
            nb[fill[b]] = a; nw[fill[b]++] = w;
        }
    }
    const order = new Int32Array(blockCount);
    const placed = new Uint8Array(blockCount);
    const score = new Float64Array(blockCount);
    // binary max-heap of (score, -index) with lazy deletion
    const hs: number[] = [], hi: number[] = [];
    const better = (a: number, b: number) => hs[a] > hs[b] || (hs[a] === hs[b] && hi[a] < hi[b]);
    const swap = (a: number, b: number) => { const ts = hs[a]; hs[a] = hs[b]; hs[b] = ts; const ti = hi[a]; hi[a] = hi[b]; hi[b] = ti; };
    const push = (sc: number, i: number) => {
        hs.push(sc); hi.push(i);
        let k = hs.length - 1;
        while (k > 0) { const p = (k - 1) >> 1; if (!better(k, p)) { break; } swap(k, p); k = p; }
    };
    const pop = () => {
        const last = hs.length - 1;
        swap(0, last); hs.pop(); hi.pop();
        let k = 0;
        for (;;) {
            const l = 2 * k + 1, r = l + 1;
            let t = k;
            if (l < hs.length && better(l, t)) { t = l; }
            if (r < hs.length && better(r, t)) { t = r; }
            if (t === k) { break; }
            swap(k, t); k = t;
        }
    };
    let next = 0, count = 0;
    while (count < blockCount) {
        let b = -1;
        while (hs.length > 0) {
            const i = hi[0], sc = hs[0];
            pop();
            if (!placed[i] && sc === score[i]) { b = i; break; }
        }
        if (b < 0) { while (placed[next]) { next++; } b = next; }
        placed[b] = 1;
        order[count++] = b;
        for (let k = deg[b]; k < deg[b + 1]; k++) {
            const o = nb[k];
            if (placed[o]) { continue; }
            score[o] += nw[k];
            push(score[o], o);
        }
    }
    return order;
}
