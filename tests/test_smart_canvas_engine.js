const assert = require('node:assert/strict');
const { test } = require('node:test');

const Engine = require('../static/js/smart-canvas-engine.js');

test('ViewportVirtualizer culls off-screen nodes above threshold while preserving pinned and group-related nodes', () => {
    const nodes = [];
    for (let i = 0; i < 60; i++) {
        nodes.push({
            id: `n_${i}`,
            type: 'smart-image',
            x: i * 500,
            y: i === 55 ? 100 : 100,
            w: 200,
            h: 200,
            running: i === 59
        });
    }
    const worldBox = Engine.ViewportVirtualizer.computeWorldViewport({ x: 0, y: 0, scale: 1 }, 1000, 800, 200);
    const getRect = n => ({ x: n.x, y: n.y, width: n.w, height: n.h });
    const visible = Engine.ViewportVirtualizer.filterVisibleNodes(nodes, getRect, worldBox, new Set(['n_40']), 48);
    const ids = new Set(visible.map(n => n.id));
    assert.ok(ids.has('n_0'), 'in-viewport node must be kept');
    assert.ok(ids.has('n_40'), 'pinned off-screen node must be kept');
    assert.ok(ids.has('n_59'), 'running off-screen node must be kept');
    assert.ok(!ids.has('n_30'), 'far off-screen idle node must be culled');

    const lowScaleBox = Engine.ViewportVirtualizer.computeWorldViewport({ x: -100, y: -100, scale: 0.05 }, 1280, 800, 200);
    assert.equal(lowScaleBox.scale, 0.05);
    assert.equal(lowScaleBox.x, 2000 - 4000);

    // Keep-alive LRU pool & LOD tier
    assert.equal(Engine.ViewportVirtualizer.computeLodTier(0.15), 'far');
    assert.equal(Engine.ViewportVirtualizer.computeLodTier(0.5), 'mid');
    assert.equal(Engine.ViewportVirtualizer.computeLodTier(1.0), 'near');

    const lruMap = new Map();
    const res1 = Engine.ViewportVirtualizer.selectNodesWithKeepAlive(
        nodes,
        getRect,
        { x: 0, y: 0, scale: 1 },
        1000,
        800,
        { overscanScreenPx: 200, virtualizeThreshold: 48, maxKeepAliveDom: 12, mountedLruMap: lruMap, tick: 1 }
    );
    assert.equal(res1.lodTier, 'near');
    assert.ok(res1.coreVisibleIds.has('n_0'), 'screen-center node must be in coreVisibleIds');
    assert.ok(res1.mountedNodes.some(n => n.id === 'n_0'));

    // Pan far right so n_0 leaves overscan: within keep-alive quota (12), n_0 stays mounted!
    const res2 = Engine.ViewportVirtualizer.selectNodesWithKeepAlive(
        nodes,
        getRect,
        { x: -15000, y: 0, scale: 1 },
        1000,
        800,
        { overscanScreenPx: 200, virtualizeThreshold: 48, maxKeepAliveDom: 12, mountedLruMap: lruMap, tick: 2 }
    );
    const ids2 = new Set(res2.mountedNodes.map(n => n.id));
    assert.ok(ids2.has('n_30'), 'newly visible node must mount');
    assert.ok(ids2.has('n_0'), 'warm off-screen node remains in keep-alive LRU pool');
    assert.ok(res2.mountedNodes.length <= 12, 'LRU keep-alive must respect maxKeepAliveDom');

    // Pan to a third region with tight cap so oldest off-screen nodes get evicted
    const res3 = Engine.ViewportVirtualizer.selectNodesWithKeepAlive(
        nodes,
        getRect,
        { x: -27000, y: 0, scale: 1 },
        1000,
        800,
        { overscanScreenPx: 200, virtualizeThreshold: 48, maxKeepAliveDom: 5, mountedLruMap: lruMap, tick: 3 }
    );
    assert.ok(res3.mountedNodes.length <= 5, 'tight keep-alive cap must evict excess nodes');
    assert.ok(!lruMap.has('n_0'), 'oldest warm node should be evicted when quota shrinks');
});

test('DiffUndoManager records minimal deltas and supports round-trip undo and redo', () => {
    const mgr = new Engine.DiffUndoManager(20);
    const state0 = {
        nodes: [
            { id: 'a', x: 10, y: 20, title: 'A' },
            { id: 'b', x: 100, y: 20, title: 'B' }
        ],
        connections: [],
        selectedId: 'a',
        selectedIds: ['a'],
        selectedImage: { nodeId: '', index: -1 }
    };
    const before = mgr.captureState(state0);
    const state1 = {
        nodes: [
            { id: 'a', x: 350, y: 420, title: 'A' },
            { id: 'b', x: 100, y: 20, title: 'B' }
        ],
        connections: [{ from: 'a', to: 'b', kind: 'flow' }],
        selectedId: 'a',
        selectedIds: ['a'],
        selectedImage: { nodeId: '', index: -1 }
    };
    const pushed = mgr.pushTransition(before, state1);
    assert.equal(pushed, true);
    assert.equal(mgr.undoStack[0].upsertedBefore.length, 1, 'only mutated node A is stored');

    const undone = mgr.undo(state1);
    assert.equal(undone.nodes.find(n => n.id === 'a').x, 10);
    assert.deepEqual(undone.connections, []);
    assert.equal(mgr.canRedo(), true);

    const redone = mgr.redo(undone);
    assert.equal(redone.nodes.find(n => n.id === 'a').x, 350);
    assert.equal(redone.connections.length, 1);
});

test('IncrementalSyncTracker returns noop, minimal patch, or put accurately', () => {
    const tracker = new Engine.IncrementalSyncTracker();
    const base = {
        title: '画布',
        icon: 'sparkles',
        nodes: [{ id: 'n1', x: 0, y: 0 }, { id: 'n2', x: 100, y: 0 }],
        connections: [],
        viewport: { x: 0, y: 0, scale: 1 },
        logs: [],
        settings: {}
    };
    assert.equal(tracker.computeDelta(base).mode, 'put');
    tracker.setBaseline(base);
    assert.equal(tracker.computeDelta(base).mode, 'noop');

    const updated = {
        ...base,
        nodes: [{ id: 'n1', x: 50, y: 0 }, { id: 'n2', x: 100, y: 0 }]
    };
    const delta = tracker.computeDelta(updated);
    assert.equal(delta.mode, 'patch');
    assert.equal(delta.body.upsert_nodes.length, 1);
    assert.equal(delta.body.upsert_nodes[0].id, 'n1');
    assert.equal(delta.body.delete_node_ids, undefined);
});

test('GraphLayoutAndAlignEngine arranges workflows as Left-to-Right storyboard stages (<= 8~10 cols) with compact sub-matrices', () => {
    const getRect = n => ({ x: n.x, y: n.y, width: n.w || 200, height: n.h || 140 });

    const groupByRows = placements => {
        const rowsMap = new Map();
        placements.forEach(p => {
            if (!rowsMap.has(p.y)) rowsMap.set(p.y, []);
            rowsMap.get(p.y).push(p);
        });
        return [...rowsMap.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, items]) => items.slice().sort((a, b) => a.x - b.x));
    };

    const assertZeroOverlaps = placements => {
        const boxes = placements.map(p => ({ id: p.id, x: p.x, y: p.y, width: 210, height: 140 }));
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i];
                const b = boxes[j];
                const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
                assert.equal(overlap, false, `arranged nodes must not overlap (${a.id} vs ${b.id})`);
            }
        }
    };

    // 1. 20 isolated nodes -> 3 clean rows of 8 + 8 + 4
    const isoNodes = Array.from({ length: 20 }, (_, i) => ({ id: `iso_${i}`, x: 50 + (i % 4) * 300, y: 50 + Math.floor(i / 4) * 200, w: 180, h: 120 }));
    const isoPlacements = Engine.GraphLayoutAndAlignEngine.arrangeNodes(isoNodes, [], getRect);
    const isoRows = groupByRows(isoPlacements);
    assert.deepEqual(isoRows.map(r => r.length), [8, 8, 4]);
    isoRows.forEach(row => {
        for (let i = 1; i < row.length; i++) {
            assert.ok(row[i].x > row[i - 1].x, 'x must increase left-to-right within each row');
        }
    });

    // 2. 1->19 fan-out workflow (with back-edge cycle):
    //    root sits at Stage 0 (left), 19 leaves form a 4-col sub-matrix at Stage 1 (right), never a 19-row vertical skyscraper
    const fanNodes = [{ id: 'root', x: 0, y: 0, w: 200, h: 120 }];
    const fanConns = [];
    for (let i = 1; i <= 19; i++) {
        fanNodes.push({ id: `leaf_${i}`, x: 400, y: i * 160, w: 200, h: 120 });
        fanConns.push({ from: 'root', to: `leaf_${i}` });
    }
    fanConns.push({ from: 'leaf_1', to: 'root' }); // intentional cycle
    const fanLayout = Engine.GraphLayoutAndAlignEngine.computeIterationLayout(fanNodes, fanConns, getRect);
    const fanMap = new Map(fanLayout.placements.map(p => [p.id, p]));
    const rootPos = fanMap.get('root');
    assert.equal(rootPos.stage, 0);
    for (let i = 1; i <= 19; i++) {
        const lp = fanMap.get(`leaf_${i}`);
        assert.equal(lp.stage, 1);
        assert.ok(lp.x >= rootPos.x + 200 + 100, 'Stage 1 leaves must sit cleanly to the right of Stage 0 root');
    }
    const leafXs = new Set(Array.from({ length: 19 }, (_, i) => fanMap.get(`leaf_${i + 1}`).x));
    assert.equal(leafXs.size, 4, '19 Stage-1 fan-out leaves must pack into a 4-column sub-matrix');
    const fanRows = groupByRows(fanLayout.placements);
    assert.ok(fanRows.every(r => r.length <= 5), `fan-out rows stay compact (<=5), got ${fanRows.map(r => r.length)}`);

    // 3. Multi-round storyboard (Stage 0 -> Stage 1(8) -> Stage 2(4) -> Stage 3(4) -> Stage 4(3)) + late auxiliary ref:
    //    - Band 0: Stage 0 (1 col) + Stage 1 (4 cols) + Stage 2 (2 cols) = 7 cols <= 8
    //    - Band 1: Stage 3 (2 cols, including pulled-up aux ref) + Stage 4 (2 cols) wraps cleanly below
    const iterNodes = [{ id: 'src', x: 0, y: 0, w: 200, h: 120 }];
    const iterConns = [];
    for (let i = 0; i < 8; i++) {
        iterNodes.push({ id: `s1_${i}`, x: 300, y: i * 150, w: 200, h: 120 });
        iterConns.push({ from: 'src', to: `s1_${i}` });
    }
    for (let i = 0; i < 4; i++) {
        iterNodes.push({ id: `s2_${i}`, x: 700, y: i * 150, w: 200, h: 120 });
        iterConns.push({ from: 's1_0', to: `s2_${i}` });
    }
    for (let i = 0; i < 3; i++) {
        iterNodes.push({ id: `s3_${i}`, x: 1100, y: i * 150, w: 200, h: 120 });
        iterConns.push({ from: 's2_0', to: `s3_${i}` });
    }
    iterNodes.push({ id: 'aux_ref', x: 20, y: 800, w: 200, h: 120 });
    for (let i = 0; i < 3; i++) {
        iterNodes.push({ id: `s4_${i}`, x: 1500, y: i * 150, w: 200, h: 120 });
        iterConns.push({ from: 's3_0', to: `s4_${i}` });
        iterConns.push({ from: 'aux_ref', to: `s4_${i}` });
    }
    const iterLayout = Engine.GraphLayoutAndAlignEngine.computeIterationLayout(iterNodes, iterConns, getRect);
    const iterMap = new Map(iterLayout.placements.map(p => [p.id, p]));
    assert.equal(iterMap.get('src').stage, 0);
    assert.equal(iterMap.get('s1_0').stage, 1);
    assert.equal(iterMap.get('s2_0').stage, 2);
    assert.equal(iterMap.get('s3_0').stage, 3);
    assert.equal(iterMap.get('aux_ref').stage, 3, 'late auxiliary reference must pull up next to Stage 4 consumers');
    assert.equal(iterMap.get('s4_0').stage, 4);
    assert.equal(iterMap.get('s2_0').bandIdx, 0, 'Stage 0+1+2 (1+4+2=7 cols) stay on Band 0');
    assert.equal(iterMap.get('s3_0').bandIdx, 1, 'Stage 3+4 wrap cleanly into Band 1');
    assert.equal(iterMap.get('s4_0').bandIdx, 1);
    assert.ok(iterMap.get('s4_0').x > iterMap.get('s3_0').x + 200, 'within Band 1, Stage 4 flows strictly right of Stage 3');
    assertZeroOverlaps(iterLayout.placements);

    // 4. 9-node chain stays on 1 row (<= 10 hard cap tail rule), 11-node chain wraps into [8, 3]
    const comp9 = Array.from({ length: 9 }, (_, i) => ({ id: `c9_${i}`, x: i * 50, y: 100, w: 180, h: 120 }));
    const conns9 = comp9.slice(1).map((n, i) => ({ from: comp9[i].id, to: n.id }));
    const rows9 = groupByRows(Engine.GraphLayoutAndAlignEngine.arrangeNodes(comp9, conns9, getRect));
    assert.deepEqual(rows9.map(r => r.length), [9]);

    const comp11 = Array.from({ length: 11 }, (_, i) => ({ id: `c11_${i}`, x: i * 50, y: 100, w: 180, h: 120 }));
    const conns11 = comp11.slice(1).map((n, i) => ({ from: comp11[i].id, to: n.id }));
    const rows11 = groupByRows(Engine.GraphLayoutAndAlignEngine.arrangeNodes(comp11, conns11, getRect));
    assert.deepEqual(rows11.map(r => r.length), [8, 3]);

    // 5. 134-node mixed simulation (multiple components + isolated): every horizontal row <= 10, zero overlaps
    const simNodes = [];
    const simConns = [];
    let cursor = 0;
    for (let g = 0; g < 15; g++) {
        const rootId = `sim_${cursor++}`;
        simNodes.push({ id: rootId, x: (g % 5) * 400, y: Math.floor(g / 5) * 400, w: 210, h: 140 });
        for (let k = 0; k < 7; k++) {
            const cid = `sim_${cursor++}`;
            simNodes.push({ id: cid, x: (g % 5) * 400 + 250, y: Math.floor(g / 5) * 400 + k * 40, w: 210, h: 140 });
            simConns.push({ from: rootId, to: cid });
        }
    }
    while (simNodes.length < 134) {
        const id = `sim_iso_${cursor++}`;
        simNodes.push({ id, x: cursor * 30, y: 2000, w: 210, h: 140 });
    }
    const simPlacements = Engine.GraphLayoutAndAlignEngine.arrangeNodes(simNodes, simConns, getRect);
    const simRows = groupByRows(simPlacements);
    assert.ok(simRows.every(r => r.length <= 10), `every row must have <= 10 nodes, got ${simRows.map(r => r.length)}`);
    assertZeroOverlaps(simPlacements);

    // 6. Live swimlanes & stage metadata on arranged workflow
    const movedIterNodes = iterNodes.map(n => ({ ...n, x: iterMap.get(n.id).x, y: iterMap.get(n.id).y, starred: n.id === 's4_0' }));
    const live = Engine.GraphLayoutAndAlignEngine.buildLiveSwimlanes(movedIterNodes, iterConns, getRect);
    assert.equal(live.lanes.length, 1);
    assert.equal(live.lanes[0].stageCount, 5);
    assert.equal(live.lanes[0].stages.length, 5);
    assert.equal(live.lanes[0].stages[0].label, '源输入');
    assert.equal(live.lanes[0].stages[4].hasStarred, true);
    assert.equal(live.nodeStageInfo.get('src').stageLabel, '源');
    assert.equal(live.nodeStageInfo.get('s2_0').stageLabel, 'R2');

    // 7. Full-lineage ancestor/descendant tracing
    const lineage = Engine.GraphLayoutAndAlignEngine.computeNodeLineage(['s2_0'], iterConns);
    assert.equal(lineage.active, true);
    assert.ok(lineage.ancestors.has('src') && lineage.ancestors.has('s1_0'));
    assert.ok(lineage.descendants.has('s3_0') && lineage.descendants.has('s4_0'));
    assert.ok(lineage.upstreamEdgeKeys.has('src->s1_0'));
    assert.ok(lineage.downstreamEdgeKeys.has('s3_0->s4_0'));

    // 8. Incremental next-stage slot positioner packs 8 siblings into a 4x2 grid instead of a vertical column
    const sourceRect = { x: 100, y: 100, width: 220, height: 180 };
    const spawnedRects = [];
    for (let k = 0; k < 8; k++) {
        const pos = Engine.GraphLayoutAndAlignEngine.computeNextStageSlotPosition(
            sourceRect,
            spawnedRects,
            [],
            { width: 220, height: 180 },
            { maxCols: 4 }
        );
        spawnedRects.push({ x: pos.x, y: pos.y, width: 220, height: 180 });
    }
    const spawnedXs = new Set(spawnedRects.map(r => r.x));
    const spawnedYs = new Set(spawnedRects.map(r => r.y));
    assert.equal(spawnedXs.size, 4, '8 incremental outputs must wrap across 4 columns');
    assert.equal(spawnedYs.size, 2, '8 incremental outputs must occupy 2 rows');

    // 9. Alignment, distribution & pack-grid
    const alignItems = [
        { id: 'n1', x: 10, y: 10, width: 100, height: 80 },
        { id: 'n2', x: 250, y: 50, width: 120, height: 80 },
        { id: 'n3', x: 600, y: 90, width: 100, height: 80 }
    ];
    const leftAligned = Engine.GraphLayoutAndAlignEngine.alignNodes(alignItems, 'align-left');
    assert.ok(leftAligned.every(p => p.x === 10));
    const distH = Engine.GraphLayoutAndAlignEngine.alignNodes(alignItems, 'distribute-h');
    const gap1 = distH[1].x - (distH[0].x + 100);
    const gap2 = distH[2].x - (distH[1].x + 120);
    assert.ok(Math.abs(gap1 - gap2) <= 1, `expected equal horizontal gap, got ${gap1} vs ${gap2}`);

    const grid12 = Array.from({ length: 12 }, (_, i) => ({ id: `g_${i}`, x: i * 10, y: i * 10, width: 150, height: 100 }));
    const packedRows = groupByRows(Engine.GraphLayoutAndAlignEngine.alignNodes(grid12, 'pack-grid'));
    assert.deepEqual(packedRows.map(r => r.length), [8, 4]);

    // 10. Drag snap alignment
    const snap = Engine.GraphLayoutAndAlignEngine.computeDragSnap(
        { x: 104, y: 203, width: 100, height: 80 },
        [{ x: 100, y: 20, width: 100, height: 80 }],
        8
    );
    assert.equal(snap.dx, -4);
    assert.ok(snap.guides.some(g => g.orientation === 'v' && g.pos === 100));
});
