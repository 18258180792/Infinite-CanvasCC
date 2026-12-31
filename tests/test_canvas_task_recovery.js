const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const smartSrc = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas.js'), 'utf8');

function extractDecl(src, kindAndName){
    const start = src.indexOf(kindAndName);
    assert.notEqual(start, -1, 'Missing declaration: ' + kindAndName);
    const rest = src.slice(start);
    const nextMatch = rest.slice(1).search(/\n(?:(?:async )?function |class |const smartTaskWsSnapshots)/);
    return nextMatch < 0 ? rest : rest.slice(0, nextMatch + 1);
}

function smartHarness(extra={}){
    let renderCalls = 0;
    let saveDelays = [];
    const context = vm.createContext({
        Map,
        Set,
        URL,
        Math,
        Number,
        Array,
        String,
        Boolean,
        Date,
        Promise,
        setTimeout,
        clearTimeout,
        nodes: [],
        smartTaskWsSnapshots: new Map(),
        smartTaskWsWakeups: new Map(),
        smartTaskWsMeta: new Map(),
        SMART_TASK_TERMINAL_STATUSES: new Set(['succeeded', 'failed', 'cancelled', 'jimeng_pending']),
        smartWsConnected: false,
        lastSmartTaskSoftRecheckAt: 0,
        activeSmartTaskPolls: new Map(),
        selectedImage: {nodeId:'', index:-1},
        MEDIA_GROUP_MAX_VISIBLE_ROWS: 3,
        imageForDisplay: img => img,
        mediaKindForItem: () => 'image',
        thumbMediaHtml: img => `<img src="${img.url}">`,
        singleMediaHtml: img => `<img src="${img.url}">`,
        imageNameBadgeHtml: () => '',
        imageResolutionBadgeHtml: () => '',
        smartMediaCornerActionsHtml: () => '',
        escapeHtml: s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        escapeAttr: s => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;'),
        tr: k => k,
        nowMs: () => 1000,
        render: () => { renderCalls += 1; },
        scheduleSave: delay => { saveDelays.push(delay); },
        completeSmartNodeWithImages: (node, images) => ({...node, images, pending:0, queued:false, running:false, pendingTasks:undefined}),
        ...extra,
    });
    const decls = [
        'function smartPendingTasks(',
        'class JimengPendingSignal',
        'class ImageTaskRecoverSignal',
        'class CanvasTaskCancelledSignal',
        'function extractUpstreamTaskId(',
        'function smartNodeInFlight(',
        'function smartNodeHasDisplayResult(',
        'function smartNodeHasCompletedResult(',
        'function mergeSmartImageLists(',
        'function mergeSmartNode(',
        'function mergeSmartNodeLists(',
        'const DELETED_NODE_TOMBSTONE_TTL_MS =',
        'function shortUpstreamTaskId(',
        'function smartPendingStageLabel(',
        'function smartPendingCellInnerHtml(',
        'function smartPendingStatusStripHtml(',
        'function nodeBodyHtml(',
        'function smartRecoverableImageTask(',
        'function imageTaskRecoverBodyHtml(',
        'function isSmartWsConnected(',
        'function smartTaskFallbackPollMs(',
        'function triggerActiveSmartTaskFallbackCheck(',
        'function setSmartWsConnectedState(',
        'function waitForSmartTaskWsEvent(',
        'function findSmartPendingTaskById(',
        'function syncSmartPendingTaskProgress(',
        'function handleCanvasTaskUpdatedMessage(',
        'async function pollSmartCanvasTask(',
        'async function waitSmartComfyTaskResult(',
    ];
    for(const decl of decls){
        vm.runInContext(extractDecl(smartSrc, decl), context);
    }
    return {
        context,
        stats: () => ({renderCalls, saveDelays}),
    };
}

test('syncSmartPendingTaskProgress binds recoverTaskId and stage immediately on running snapshot', () => {
    const node = {
        id: 'node-1',
        type: 'smart-image',
        pending: 1,
        images: [],
        pendingTasks: [{taskId: 'local-1', kind: 'image', providerId: 'soonstudio', model: 'seedream-v5-pro'}],
    };
    const {context, stats} = smartHarness({nodes: [node]});
    context.handleCanvasTaskUpdatedMessage({
        task_id: 'local-1',
        task: {
            id: 'local-1',
            status: 'running',
            stage: 'polling',
            upstream_task_id: 'upstream-abcdef123456',
            provider_id: 'soonstudio',
            model: 'seedream-v5-pro',
        },
    });
    assert.equal(node.pendingTasks[0].recoverTaskId, 'upstream-abcdef123456');
    assert.equal(node.pendingTasks[0].stage, 'polling');
    assert.equal(stats().renderCalls, 1);
    assert.deepEqual(stats().saveDelays, [150]);
});

test('pollSmartCanvasTask converts HTTP 404 after server restart into ImageTaskRecoverSignal when recoverTaskId is bound', async () => {
    const node = {
        id: 'node-1',
        type: 'smart-image',
        pending: 1,
        images: [],
        pendingTasks: [{
            taskId: 'local-404',
            kind: 'image',
            providerId: 'grsai',
            recoverTaskId: 'grsai-task-7788',
            stage: 'polling',
        }],
    };
    const {context} = smartHarness({
        nodes: [node],
        fetch: async () => ({ok: false, status: 404, text: async () => 'not found'}),
    });
    await assert.rejects(
        () => context.pollSmartCanvasTask('local-404'),
        err => Boolean(err && err.imageTaskRecover && err.recoverTaskId === 'grsai-task-7788' && err.autoQuery === true)
    );
});

test('smartNodeHasCompletedResult and mergeSmartNode keep remaining pendingTasks when 1 of N images is done', () => {
    const localNode = {
        id: 'node-multi',
        type: 'smart-image',
        pending: 1,
        runFinishedAt: 500,
        images: [{url: '/assets/output/done-1.png'}],
        pendingTasks: [{taskId: 'local-2', kind: 'image', providerId: 'soonstudio', recoverTaskId: 'up-2', failed: true}],
    };
    const {context} = smartHarness({
        nodes: [localNode],
        cleanHistoryImages: imgs => imgs || [],
    });
    assert.equal(context.smartNodeHasCompletedResult(localNode), false);
    const merged = context.mergeSmartNode(localNode, {
        ...localNode,
        images: [{url: '/assets/output/done-1.png'}],
    });
    assert.equal(merged.pendingTasks.length, 1);
    assert.equal(merged.pendingTasks[0].recoverTaskId, 'up-2');
});

test('nodeBodyHtml renders accepted task id pill while running and recovery strip even when imgs.length >= 1', () => {
    const runningNode = {
        id: 'n-run',
        type: 'smart-image',
        pending: 1,
        images: [],
        pendingTasks: [{taskId: 'local-run', recoverTaskId: '1234567890abcdef', stage: 'polling'}],
    };
    const partialNode = {
        id: 'n-partial',
        type: 'smart-image',
        pending: 1,
        images: [{url: '/assets/output/one.png'}],
        pendingTasks: [{taskId: 'local-fail', recoverTaskId: 'upstream-recover-99', failed: true}],
    };
    const {context} = smartHarness({nodes: [runningNode, partialNode]});
    const runningHtml = context.nodeBodyHtml(runningNode, {width: 260, height: 180, cols: 1, thumb: 96});
    assert.ok(runningHtml.includes('已受理'));
    assert.ok(runningHtml.includes('data-copy-task-id="1234567890abcdef"'));

    const partialHtml = context.nodeBodyHtml(partialNode, {width: 260, height: 180, cols: 1, thumb: 96});
    assert.ok(partialHtml.includes('smart-pending-strip'));
    assert.ok(partialHtml.includes('data-image-task-query="n-partial"'));
    assert.ok(partialHtml.includes('data-task-id="local-fail"'));
    assert.ok(partialHtml.includes('data-copy-task-id="upstream-recover-99"'));
});

test('pollSmartCanvasTask handles video recovery, non-recoverable business failures, cancellation, and stage pills', async () => {
    const recNode = {
        id: 'n-vid-rec',
        type: 'smart-image',
        pending: 1,
        images: [],
        pendingTasks: [{taskId: 'canvas_vid_rec1', kind: 'video', providerId: 'soonstudio'}],
    };
    const {context} = smartHarness({
        nodes: [recNode],
        fetch: async url => {
            if(String(url).includes('canvas_vid_rec1')){
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        id: 'canvas_vid_rec1',
                        status: 'failed',
                        type: 'canvas-video',
                        provider_id: 'soonstudio',
                        upstream_task_id: 'rw-up-1',
                        recoverable: true,
                        error: 'timeout',
                    }),
                };
            }
            if(String(url).includes('canvas_vid_biz1')){
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        id: 'canvas_vid_biz1',
                        status: 'failed',
                        type: 'canvas-video',
                        provider_id: 'soonstudio',
                        upstream_task_id: 'rw-up-2',
                        recoverable: false,
                        error: 'invalid param',
                    }),
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: 'canvas_vid_cancel1',
                    status: 'cancelled',
                    error: '任务已取消',
                }),
            };
        },
    });

    await assert.rejects(
        () => context.pollSmartCanvasTask('canvas_vid_rec1'),
        err => Boolean(err && err.imageTaskRecover && err.kind === 'video' && err.recoverTaskId === 'rw-up-1')
    );

    await assert.rejects(
        () => context.pollSmartCanvasTask('canvas_vid_biz1'),
        err => Boolean(err && !err.imageTaskRecover && String(err.message || '').includes('invalid param'))
    );

    await assert.rejects(
        () => context.pollSmartCanvasTask('canvas_vid_cancel1'),
        err => Boolean(err && err.canvasTaskCancelled === true)
    );

    const cellHtml = context.smartPendingCellInnerHtml({taskId: 'canvas_vid_up1', stage: 'uploading'}, 'n-1');
    assert.ok(cellHtml.includes('上传素材中…'));
    assert.ok(cellHtml.includes('data-cancel-canvas-task="n-1"'));
});

test('mergeSmartNodeLists enforces deletion tombstones and prevents multi-tab or 409 card resurrection', () => {
    const {context} = smartHarness({
        cleanHistoryImages: imgs => imgs || [],
    });

    const nodeKeep = { id: 'n-keep', type: 'smart-image', images: [] };
    const nodeDeletedInTabA = { id: 'n-del-a', type: 'smart-image', images: [{ url: '/output/del-a.png' }] };
    const nodeDeletedInTabB = { id: 'n-del-b', type: 'smart-image', images: [{ url: '/output/del-b.png' }] };
    const nodeInFlight = { id: 'n-busy', type: 'smart-image', pending: 1, pendingTasks: [{ taskId: 't1' }], images: [] };
    const nodeNewLocal = { id: 'n-new', type: 'smart-image', images: [] };

    // 1) Tab A deleted n-del-a locally; stale 409 server snapshot still has n-del-a -> must NOT resurrect
    //    Tab B deleted n-del-b (in remoteDeleted); Tab A has stale local n-del-b -> must drop n-del-b
    //    n-busy is actively running in Tab A -> still kept safely; n-new was newly created -> kept
    const merged = context.mergeSmartNodeLists(
        [nodeKeep, nodeDeletedInTabB, nodeInFlight, nodeNewLocal],
        [nodeKeep, nodeDeletedInTabA],
        {
            localDeleted: { 'n-del-a': 1000 },
            remoteDeleted: { 'n-del-b': 1000 },
        }
    );
    const ids = [...merged.map(n => n.id)];
    assert.deepEqual(ids, ['n-keep', 'n-busy', 'n-new']);
});

test('failed temporary branch node recorded with recordDeletedNodeIds is not resurrected with stale pendingTasks', () => {
    const canvas = { id: 'c1', nodes: [], connections: [], deleted_node_ids: {} };
    const {context} = smartHarness({
        canvas,
        cleanHistoryImages: imgs => imgs || [],
    });
    for(const decl of ['function pruneDeletedNodeIdsMap(', 'function recordDeletedNodeIds(']){
        vm.runInContext(extractDecl(smartSrc, decl), context);
    }

    const branchNode = { id: 'n-fail-branch', type: 'smart-image', pending: 1, pendingTasks: [{ taskId: 'canvas_vid_dead', kind: 'video' }], images: [] };
    context.recordDeletedNodeIds([branchNode.id]);

    const staleRemoteBranch = { ...branchNode };
    const sourceNode = { id: 'n-src', type: 'smart-image', images: [{ url: '/assets/src.png' }] };
    const merged = context.mergeSmartNodeLists(
        [sourceNode],
        [sourceNode, staleRemoteBranch],
        {
            localDeleted: vm.runInContext('pruneDeletedNodeIdsMap(localDeletedNodeIds)', context),
            remoteDeleted: context.pruneDeletedNodeIdsMap(canvas.deleted_node_ids),
        }
    );
    const ids = [...merged.map(n => n.id)];
    assert.deepEqual(ids, ['n-src']);
    assert.ok(canvas.deleted_node_ids['n-fail-branch'] > 0);
});

test('pollSmartCanvasTask resolves via WebSocket push with zero HTTP fetches when WS is connected', async () => {
    const node = {
        id: 'n-ws-1',
        type: 'smart-image',
        pending: 1,
        images: [],
        pendingTasks: [{taskId: 'canvas_img_ws1', kind: 'image', providerId: 'soonstudio'}],
    };
    let fetchCount = 0;
    const {context} = smartHarness({
        nodes: [node],
        smartWsConnected: true,
        SMART_TASK_WS_FALLBACK_MS: 5000,
        fetch: async () => {
            fetchCount += 1;
            return {ok: true, status: 200, json: async () => ({id: 'canvas_img_ws1', status: 'running'})};
        },
    });
    const pending = context.pollSmartCanvasTask('canvas_img_ws1');
    setTimeout(() => {
        context.handleCanvasTaskUpdatedMessage({
            task_id: 'canvas_img_ws1',
            task: {id: 'canvas_img_ws1', status: 'running', stage: 'polling', upstream_task_id: 'up-ws-1', ws_seq: 1, updated_at: 100},
        });
    }, 15);
    setTimeout(() => {
        context.handleCanvasTaskUpdatedMessage({
            task_id: 'canvas_img_ws1',
            task: {id: 'canvas_img_ws1', status: 'succeeded', stage: 'succeeded', ws_seq: 2, updated_at: 200, result: {images: ['/assets/output/ws1.png']}},
        });
    }, 40);
    const out = await pending;
    assert.deepEqual([...out.images], ['/assets/output/ws1.png']);
    assert.equal(fetchCount, 0);
    assert.equal(node.pendingTasks[0].recoverTaskId, 'up-ws-1');
    // Stale late non-terminal update after terminal must be ignored
    const acceptedLate = context.handleCanvasTaskUpdatedMessage({
        task_id: 'canvas_img_ws1',
        task: {id: 'canvas_img_ws1', status: 'running', stage: 'submitting', ws_seq: 1, updated_at: 50},
    });
    assert.equal(acceptedLate, false);
});

test('pollSmartCanvasTask wakes immediately on WS reconnect and on truncated WS payload', async () => {
    let fetchCalls = 0;
    const {context} = smartHarness({
        smartWsConnected: true,
        SMART_TASK_WS_FALLBACK_MS: 10000,
        fetch: async () => {
            fetchCalls += 1;
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: 'canvas_img_trunc',
                    status: 'succeeded',
                    result: {images: ['/assets/output/full.png']},
                }),
            };
        },
    });
    const pendingTrunc = context.pollSmartCanvasTask('canvas_img_trunc');
    setTimeout(() => {
        context.handleCanvasTaskUpdatedMessage({
            task_id: 'canvas_img_trunc',
            task: {id: 'canvas_img_trunc', status: 'succeeded', ws_result_truncated: true, ws_seq: 10, updated_at: 300},
        });
    }, 15);
    const outTrunc = await pendingTrunc;
    assert.deepEqual([...outTrunc.images], ['/assets/output/full.png']);
    assert.equal(fetchCalls, 1);

    // Reconnect wake-up triggers immediate fallback HTTP check
    let reconnectFetches = 0;
    const {context: ctx2} = smartHarness({
        smartWsConnected: true,
        SMART_TASK_WS_FALLBACK_MS: 10000,
        fetch: async () => {
            reconnectFetches += 1;
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: 'canvas_img_reconn',
                    status: 'succeeded',
                    result: {images: ['/assets/output/reconn.png']},
                }),
            };
        },
    });
    const pendingReconn = ctx2.pollSmartCanvasTask('canvas_img_reconn');
    setTimeout(() => {
        ctx2.setSmartWsConnectedState(true, true);
    }, 20);
    const outReconn = await pendingReconn;
    assert.deepEqual([...outReconn.images], ['/assets/output/reconn.png']);
    assert.equal(reconnectFetches, 1);
});

test('waitSmartComfyTaskResult resolves via WebSocket push with zero HTTP fetches when WS is connected', async () => {
    let fetchCount = 0;
    const {context} = smartHarness({
        smartWsConnected: true,
        SMART_TASK_WS_FALLBACK_MS: 10000,
        resultMediaUrls: obj => (obj?.images || []),
        fetch: async () => {
            fetchCount += 1;
            return {ok: true, status: 200, json: async () => ({id: 'canvas_comfy_1', status: 'running'})};
        },
    });
    const pending = context.waitSmartComfyTaskResult('canvas_comfy_1');
    setTimeout(() => {
        context.handleCanvasTaskUpdatedMessage({
            task_id: 'canvas_comfy_1',
            task: {id: 'canvas_comfy_1', status: 'succeeded', ws_seq: 1, result: {images: ['/assets/output/comfy.png']}},
        });
    }, 20);
    const out = await pending;
    assert.deepEqual([...out.images], ['/assets/output/comfy.png']);
    assert.equal(fetchCount, 0);
});

test('smartPreviewImgHtml defaults to lazy WebP preview endpoint while preserving original src', () => {
    const {context} = smartHarness({
        window: {location: {origin: 'http://127.0.0.1:3000'}},
        displayMediaUrl: item => (typeof item === 'string' ? item : item?.url || ''),
        outputUrlLooksVideo: () => false,
    });
    for(const decl of ['function smartOriginalMediaUrl(', 'function smartMediaPreviewUrl(', 'function smartPreviewImgHtml(']){
        vm.runInContext(extractDecl(smartSrc, decl), context);
    }
    const html = context.smartPreviewImgHtml({url: '/assets/output/sample.png'}, 768, 'class="node-img"');
    assert.ok(html.includes('loading="lazy"'));
    assert.ok(html.includes('decoding="async"'));
    assert.ok(html.includes('/api/media-preview?w=768&amp;url=%2Fassets%2Foutput%2Fsample.png'));
    assert.ok(html.includes('data-original-src="/assets/output/sample.png"'));
});
