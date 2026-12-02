const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const agentSrc = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas-agent.js'), 'utf8');
const engineSrc = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas-engine.js'), 'utf8');

function loadAgentPureHelpers() {
    const start = agentSrc.indexOf('const AGENT_LAYOUT_DEFAULTS =');
    const end = agentSrc.indexOf('/* ===== End Pure Agent Helpers ===== */', start);
    assert.ok(start > 0 && end > start, 'pure agent helper anchors must stay intact');

    const tokenStart = agentSrc.indexOf('function buildGeneratedNodeComposerTokens(');
    const tokenEnd = agentSrc.indexOf('/* ===== Direct Canvas Node Click', tokenStart);
    assert.ok(tokenStart > 0 && tokenEnd > tokenStart, 'composer token builder anchors must stay intact');

    const sandbox = {
        tr: k => k,
        escapeHtml: s => String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;'),
        mentionTokenHtml: ref => `<span class="mention-image-token" data-node-id="${ref.nodeId}" data-url="${ref.url}">${ref.name}</span>`
    };
    vm.createContext(sandbox);
    vm.runInContext(
        engineSrc + '\n' + agentSrc.slice(start, end) + '\n' + agentSrc.slice(tokenStart, tokenEnd),
        sandbox
    );
    return sandbox;
}

test('runTopologicalTaskRecords executes step_id DAG sequentially, refreshes downstream tokens, and skips failed upstream chains', async () => {
    const sb = loadAgentPureHelpers();

    // 1) Diamond + sequential pipeline: (step_a, step_b) concurrent -> step_join waits for both
    const timeline = [];
    const nodeStore = new Map([
        ['n_a', { id: 'n_a', images: [] }],
        ['n_b', { id: 'n_b', images: [] }],
        ['n_join', { id: 'n_join', images: [], queued: false, promptDraftHtml: '' }]
    ]);
    const records = [
        { targetNodeId: 'n_a', _upstreamNodeIds: [], prompt: 'generate background' },
        { targetNodeId: 'n_b', _upstreamNodeIds: [], prompt: 'generate foreground' },
        { targetNodeId: 'n_join', _upstreamNodeIds: ['n_a', 'n_b'], prompt: '把 图片 2 放进 图片 1 场景' }
    ];

    let queuedAtLaunch = false;
    await sb.runTopologicalTaskRecords(records, {
        onMarkQueued(rec) {
            nodeStore.get(rec.targetNodeId).queued = true;
        },
        onAfterMarkQueued() {
            queuedAtLaunch = nodeStore.get('n_join').queued === true && nodeStore.get('n_a').queued !== true;
        },
        onRefreshBeforeRun(rec) {
            const node = nodeStore.get(rec.targetNodeId);
            node.queued = false;
            const srcDetails = rec._upstreamNodeIds.map((uid, idx) => ({
                baseNodeId: uid,
                subImageIndex: 0,
                primaryUrl: nodeStore.get(uid).images[0].url,
                primaryKind: 'image',
                index: idx + 1
            }));
            const built = sb.buildGeneratedNodeComposerTokens(rec.prompt, srcDetails);
            rec.composerHtml = built.html;
            rec.promptRefs = built.promptRefs;
            node.promptDraftHtml = built.html;
        },
        async executeRecord(rec) {
            timeline.push(`start:${rec.targetNodeId}`);
            await new Promise(r => setTimeout(r, rec.targetNodeId === 'n_a' ? 25 : 10));
            nodeStore.get(rec.targetNodeId).images.push({ url: `/assets/output/${rec.targetNodeId}.png` });
            timeline.push(`end:${rec.targetNodeId}`);
        },
        hasGeneratedOutput(rec) {
            return (nodeStore.get(rec.targetNodeId).images || []).length > 0;
        }
    });

    assert.equal(queuedAtLaunch, true, 'downstream task must enter queued state before root launches');
    assert.ok(timeline.indexOf('end:n_a') < timeline.indexOf('start:n_join'));
    assert.ok(timeline.indexOf('end:n_b') < timeline.indexOf('start:n_join'));
    assert.equal(nodeStore.get('n_join').queued, false);
    assert.ok(nodeStore.get('n_join').promptDraftHtml.includes('/assets/output/n_a.png'));
    assert.ok(nodeStore.get('n_join').promptDraftHtml.includes('/assets/output/n_b.png'));

    // 2) Upstream failure stops downstream cleanly without executing downstream
    const skipped = [];
    const executed = [];
    await sb.runTopologicalTaskRecords(
        [
            { targetNodeId: 'n_fail', _upstreamNodeIds: [] },
            { targetNodeId: 'n_after', _upstreamNodeIds: ['n_fail'] }
        ],
        {
            onSkipBlocked(rec) { skipped.push(rec.targetNodeId); },
            async executeRecord(rec) { executed.push(rec.targetNodeId); },
            hasGeneratedOutput() { return false; }
        }
    );
    assert.deepEqual(executed, ['n_fail']);
    assert.deepEqual(skipped, ['n_after']);
});

test('computeAgentGridSlotPosition arranges root/upload nodes in compact 4-column rows avoiding obstacles', () => {
    const sb = loadAgentPureHelpers();
    const obstacles = [];
    const positions = [];

    for (let i = 0; i < 6; i++) {
        const pos = sb.computeAgentGridSlotPosition(
            100,
            200,
            { width: 280, height: 240 },
            obstacles,
            i,
            { maxCols: 4, colGap: 32, rowGap: 36 }
        );
        positions.push(pos);
        obstacles.push({ x: pos.x, y: pos.y, width: 280, height: 240 });
    }

    assert.deepEqual(positions.map(p => [p.col, p.row]), [
        [0, 0], [1, 0], [2, 0], [3, 0],
        [0, 1], [1, 1]
    ]);
    assert.ok(positions[1].x > positions[0].x);
    assert.equal(positions[4].x, positions[0].x);
    assert.ok(positions[4].y > positions[0].y);
});

test('formatCompactCanvasSemanticMap summarizes 210 nodes with swimlane stages and respects size bounds', () => {
    const sb = loadAgentPureHelpers();
    const nodes = [];
    const connections = [];
    for (let i = 1; i <= 200; i++) {
        nodes.push({
            id: `n_${i}`,
            x: (i % 10) * 320,
            y: Math.floor(i / 10) * 280,
            w: 260,
            h: 220,
            title: i % 5 === 0 ? `猫砂定稿_${i}` : `节点_${i}`,
            starred: i === 150 || i === 151
        });
        if (i % 4 !== 1 && i <= 160) {
            connections.push({ from: `n_${i - 1}`, to: `n_${i}`, kind: 'flow' });
        }
    }

    const swimlanes = sb.SmartCanvasEngine.GraphLayoutAndAlignEngine.buildLiveSwimlanes(
        nodes,
        connections,
        n => ({ x: n.x, y: n.y, width: n.w, height: n.h }),
        { getTitle: n => n.title }
    );
    const out = sb.formatCompactCanvasSemanticMap(
        nodes,
        swimlanes,
        n => n.title,
        () => '生成图'
    );

    assert.equal(out.allNodeIds.length, 200);
    assert.ok(out.mapText.includes('【全画布全局语义索引（共 200 个节点'));
    assert.ok(out.mapText.includes('#150 id=n_150'));
    assert.ok(out.mapText.includes('⭐'));
    assert.ok(out.mapText.length <= 10800);
});

test('multi-turn working memory prioritizes thread lineage over unrelated selection and recovers deleted nodes', () => {
    const sb = loadAgentPureHelpers();
    const nodeDetails = new Map([
        ['orig_1', { id: 'orig_1', baseNodeId: 'orig_1', title: '原底图', image_urls: ['/img/orig_1.png'], text: '' }],
        ['orig_2', { id: 'orig_2', baseNodeId: 'orig_2', title: '风格图', image_urls: ['/img/orig_2.png'], text: '' }],
        ['gen_1', { id: 'gen_1', baseNodeId: 'gen_1', title: '第1轮生成', image_urls: ['/img/gen_1.png'], text: '以图片 1 为底图参考图片 2 配色' }],
        ['other_x', { id: 'other_x', baseNodeId: 'other_x', title: '无关节点X', image_urls: ['/img/other_x.png'], text: '' }]
    ]);
    const resolveRef = rk => nodeDetails.get(rk) || null;

    // Case A: Round 1 generated node exists, user accidentally clicked other_x and says "比例不对，改成9:16"
    const threadA = {
        messages: [
            {
                role: 'user',
                content: '让图1参考图2的颜色生成',
                segments: [
                    { type: 'token', refKey: 'orig_1', baseNodeId: 'orig_1', name: '原底图' },
                    { type: 'token', refKey: 'orig_2', baseNodeId: 'orig_2', name: '风格图' }
                ]
            },
            {
                role: 'assistant',
                content: '已生成第1版',
                createdTasks: [{
                    targetNodeId: 'gen_1',
                    title: '第1轮生成',
                    sourceNodeIds: ['orig_1', 'orig_2'],
                    aspectRatio: '1:1',
                    prompt: '以图片 1 为底图，参考图片 2 的风格与配色生成海报'
                }]
            }
        ]
    };

    const focusA = sb.collectThreadWorkingMemoryRefs(threadA, resolveRef);
    assert.deepEqual(Array.from(focusA.map(f => f.id)), ['gen_1', 'orig_1', 'orig_2']);
    assert.equal(focusA[0].is_upstream_origin, false);
    assert.equal(focusA[1].is_upstream_origin, true);
    assert.equal(focusA[2].is_upstream_origin, true);

    const candsA = sb.selectFollowupCandidateItems({
        selectedDetails: [{ ...nodeDetails.get('other_x'), selected: true, mentioned: false }],
        threadFocus: focusA,
        messageText: '比例不对，改成9:16并补上细节'
    });
    assert.deepEqual(Array.from(candsA.map(c => c.id)), ['gen_1', 'orig_1', 'orig_2', 'other_x']);
    assert.equal(candsA[0].index, 1);

    const histA = sb.buildAgentHistoryForApi(threadA.messages, resolveRef);
    assert.ok(histA[1].content.includes('已生成图片'));
    assert.ok(histA[1].content.includes('比例: 1:1'));
    assert.ok(histA[1].content.includes('图片 1=orig_1(原底图)'));
    assert.ok(histA[1].content.includes('以图片 1 为底图，参考图片 2 的风格与配色生成海报'));

    // Case B: User deleted gen_1 before complaining -> orig_1 & orig_2 become primary non-upstream focus
    nodeDetails.delete('gen_1');
    const focusB = sb.collectThreadWorkingMemoryRefs(threadA, resolveRef);
    assert.deepEqual(Array.from(focusB.map(f => f.id)), ['orig_1', 'orig_2']);
    assert.equal(focusB[0].is_upstream_origin, false);
    assert.equal(focusB[1].is_upstream_origin, false);
    const histB = sb.buildAgentHistoryForApi(threadA.messages, resolveRef);
    assert.ok(histB[1].content.includes('节点已移除'));

    // Case C: User explicitly says "用我选中的节点" -> selectedDetails takes priority
    const candsC = sb.selectFollowupCandidateItems({
        selectedDetails: [{ ...nodeDetails.get('other_x'), selected: true, mentioned: false }],
        threadFocus: focusB,
        messageText: '改成用我当前选中的这张图做'
    });
    assert.deepEqual(Array.from(candsC.map(c => c.id)), ['other_x', 'orig_1', 'orig_2']);
});
