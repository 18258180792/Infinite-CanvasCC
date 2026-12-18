const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const smartCanvasHtml = fs.readFileSync(path.join(ROOT, 'static/smart-canvas.html'), 'utf8');
const smartCanvasJs = fs.readFileSync(path.join(ROOT, 'static/js/smart-canvas.js'), 'utf8');
const smartCanvasCss = fs.readFileSync(path.join(ROOT, 'static/css/smart-canvas.css'), 'utf8');

function extractDecl(src, kindAndName) {
    const start = src.indexOf(kindAndName);
    assert.notEqual(start, -1, `Missing declaration: ${kindAndName}`);
    const rest = src.slice(start);
    const nextMatch = rest.slice(1).search(/\n(?:(?:async )?function |class |const SMART_SHORTCUT|shell\.addEventListener)/);
    return nextMatch < 0 ? rest : rest.slice(0, nextMatch + 1);
}

test('composer sits under #shell outside #world, uses compact defaults, and scales smoothly by node screen width', () => {
    const worldStart = smartCanvasHtml.indexOf('<div id="world" class="world">');
    const worldEnd = smartCanvasHtml.indexOf('<div id="composer" class="composer">');
    assert.ok(worldStart !== -1 && worldEnd > worldStart);
    const worldSlice = smartCanvasHtml.slice(worldStart, worldEnd);
    assert.ok(worldSlice.includes('</div>'), '#world must close before #composer begins');
    assert.ok(!smartCanvasJs.includes("world.appendChild(composerEl)"), 'render() must not move composer back inside #world');
    assert.ok(smartCanvasCss.includes('transform-origin:top center'), 'smart-canvas.css must set transform-origin:top center on .composer');
    assert.ok(smartCanvasCss.includes('scale(var(--composer-scale, 1))'), 'smart-canvas.css must scale .composer via --composer-scale');

    const composerStyle = {
        setProperty(k, v) { this[k] = v; },
        getPropertyValue(k) { return this[k] || ''; },
    };
    const composerClasses = new Set();
    const composerEl = {
        style: composerStyle,
        dataset: {},
        offsetHeight: 196,
        classList: {
            toggle(name, force) {
                if (force) composerClasses.add(name);
                else composerClasses.delete(name);
                return force;
            },
        },
    };
    const ctx = vm.createContext({
        shell: { clientWidth: 1280, clientHeight: 800, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }) },
        document: { getElementById: id => id === 'smartLeftDock' ? { getBoundingClientRect: () => ({ left: 16, right: 60, width: 44 }) } : null },
        composer: composerEl,
        viewport: { x: 100, y: 80, scale: 0.35 },
        nodeRect: n => ({ x: n.x, y: n.y, width: n.w, height: n.h }),
        safeScale: s => Number(s) || 1,
        currentStudioUiScale: () => 1,
        settings: { promptH: 124 },
    });
    vm.runInContext(
        extractDecl(smartCanvasJs, 'const COMPOSER_W_DEFAULT =') + '\n' +
        extractDecl(smartCanvasJs, 'function clampNumber(') + '\n' +
        extractDecl(smartCanvasJs, 'function composerCardWidth(') + '\n' +
        extractDecl(smartCanvasJs, 'function promptBaseHeight(') + '\n' +
        extractDecl(smartCanvasJs, 'function computeComposerVisualScale(') + '\n' +
        extractDecl(smartCanvasJs, 'function smartLeftDockSafeLeftInset(') + '\n' +
        extractDecl(smartCanvasJs, 'function positionComposerForNode('),
        ctx
    );

    assert.equal(ctx.composerCardWidth(), 460);
    assert.equal(ctx.promptBaseHeight(), 68, 'legacy 124 promptH without promptHUserSet should use compact 68px');
    ctx.settings = { promptH: 225, promptHUserSet: true, composerW: 620 };
    assert.equal(ctx.promptBaseHeight(), 225, 'user-resized promptH must be preserved');
    assert.equal(ctx.composerCardWidth(), 620, 'user-resized composerW must be preserved');
    ctx.settings = {};
    assert.equal(vm.runInContext('COMPOSER_W_DEFAULT', ctx), 460);
    assert.equal(vm.runInContext('PROMPT_H_DEFAULT', ctx), 68);

    // Low zoom 35% on 440px node (screen width 154px) & 280px node (screen width 98px)
    ctx.positionComposerForNode({ id: 'n1', x: 500, y: 300, w: 440, h: 440 });
    assert.equal(composerStyle.width, '460px');
    const s35 = Number(composerEl.dataset.composerScale);
    assert.ok(s35 >= 0.68 && s35 <= 0.78, `35% scale out of range: ${s35}`);
    const w35 = 460 * s35;
    assert.ok(w35 >= 305 && w35 <= 360, `35% visual width unexpected: ${w35}`);
    assert.ok(composerClasses.has('composer-scaled'), 'scaled composer should toggle composer-scaled class');

    const small35 = ctx.computeComposerVisualScale(280 * 0.35, { uiScale: 1 });
    assert.ok(small35 >= 0.68 && small35 <= 0.74, `35% small node scale out of range: ${small35}`);

    // Mid zoom 55% on 440px node (screen width 242px)
    ctx.viewport.scale = 0.55;
    ctx.positionComposerForNode({ id: 'n1', x: 500, y: 300, w: 440, h: 440 });
    const s55 = Number(composerEl.dataset.composerScale);
    assert.ok(s55 > s35 && s55 >= 0.78 && s55 <= 0.88, `55% scale out of range: ${s55}`);

    // High zoom 95% on 440px node (screen width 418px)
    ctx.viewport.scale = 0.95;
    ctx.positionComposerForNode({ id: 'n1', x: 300, y: 120, w: 440, h: 440 });
    const s95 = Number(composerEl.dataset.composerScale);
    assert.ok(s95 > s55 && s95 >= 0.94 && s95 <= 1.0, `95% scale out of range: ${s95}`);

    // Very high zoom 150% caps at 1.0
    const s150 = ctx.computeComposerVisualScale(440 * 1.5, { uiScale: 1 });
    assert.equal(s150, 1.0);

    // --studio-ui-scale damping
    const sUi80 = ctx.computeComposerVisualScale(440 * 0.95, { uiScale: 0.8 });
    assert.ok(sUi80 < s95, `uiScale 0.8 (${sUi80}) should be smaller than uiScale 1.0 (${s95})`);

    // Left-dock safe inset, right-edge clamp, and bottom flip-to-top using visual rect
    ctx.viewport = { x: 0, y: 0, scale: 0.45 };
    ctx.positionComposerForNode({ id: 'n-left', x: -100, y: 1400, w: 300, h: 200 });
    const sLeft = Number(composerEl.dataset.composerScale);
    const visWLeft = 460 * sLeft;
    const leftVal = parseInt(composerStyle.left, 10);
    const topVal = parseInt(composerStyle.top, 10);
    const visualLeft = leftVal + 460 / 2 - visWLeft / 2;
    assert.ok(visualLeft >= 83, `visualLeft (${visualLeft}) must clear left dock`);
    assert.ok(topVal < 1400 * 0.45, `bottom overflow should flip above node, got top=${topVal}`);

    ctx.positionComposerForNode({ id: 'n-right', x: 2900, y: 200, w: 300, h: 200 });
    const sRight = Number(composerEl.dataset.composerScale);
    const visWRight = 460 * sRight;
    const rightVal = parseInt(composerStyle.left, 10);
    const visualRight = rightVal + 460 / 2 + visWRight / 2;
    assert.ok(visualRight <= 1280 - 15, `visualRight (${visualRight}) must stay inside right viewport`);
});

test('classifyCanvasWheelEvent distinguishes trackpad pinch, two-finger pan, gesture latch, and mouse wheel', () => {
    const ctx = vm.createContext({});
    vm.runInContext(extractDecl(smartCanvasJs, 'function classifyCanvasWheelEvent('), ctx);

    const pinch = ctx.classifyCanvasWheelEvent({ ctrlKey: true, deltaX: 0, deltaY: -12, deltaMode: 0 }, { now: 1000 });
    assert.equal(pinch.action, 'zoom');
    assert.equal(pinch.isPinch, true);

    const twoFingerPan = ctx.classifyCanvasWheelEvent({ deltaX: 18, deltaY: 24, deltaMode: 0 }, { now: 1000 });
    assert.equal(twoFingerPan.action, 'pan');
    assert.equal(twoFingerPan.dx, 18);
    assert.equal(twoFingerPan.dy, 24);
    assert.equal(twoFingerPan.isTrackpad, true);

    // Even vertical discrete-looking delta during active trackpad pan stays pan
    const latchedPan = ctx.classifyCanvasWheelEvent({ deltaX: 0, deltaY: 120, deltaMode: 0 }, { now: 1200, lastTrackpadPanAt: 1050 });
    assert.equal(latchedPan.action, 'pan');

    // Discrete mouse wheel step zooms
    const mouseWheel = ctx.classifyCanvasWheelEvent({ deltaX: 0, deltaY: 120, deltaMode: 0, wheelDeltaY: -120 }, { now: 2000, lastTrackpadPanAt: 100 });
    assert.equal(mouseWheel.action, 'zoom');
    assert.equal(mouseWheel.isPinch, false);

    // Line-mode mouse wheel zooms
    const lineWheel = ctx.classifyCanvasWheelEvent({ deltaX: 0, deltaY: -3, deltaMode: 1 }, { now: 2000 });
    assert.equal(lineWheel.action, 'zoom');
});

test('deleting running paid-task node asks for confirmation before cancelling server tasks', async () => {
    let cancelCalls = 0;
    let confirmCalls = 0;
    let confirmDecision = false;
    const runningNode = { id: 'n-run', type: 'smart-image', title: '生成中', pending: 1, pendingTasks: [{ taskId: 't-paid-1' }], images: [] };
    const idleNode = { id: 'n-idle', type: 'smart-image', title: '空闲', pending: 0, images: [] };

    const ctx = vm.createContext({
        nodes: [runningNode, idleNode],
        selectedId: '',
        selectedIds: [],
        selectedImage: { nodeId: '', index: -1 },
        canvas: { connections: [], deleted_node_ids: {} },
        smartPendingTasks: n => Array.isArray(n?.pendingTasks) ? n.pendingTasks : [],
        smartRecoverableImageTask: () => null,
        isHistoryGroupNode: () => false,
        isSmartGroupNode: () => false,
        smartGroupMembers: () => [],
        smartSemanticNodeTitle: n => n.title,
        pushUndo: () => {},
        undoSuppressed: false,
        render: () => {},
        scheduleSave: () => {},
        clearNodeMediaBeforeDelete: () => false,
        deleteNode: id => {
            cancelCalls += 1;
            ctx.nodes = ctx.nodes.filter(n => n.id !== id);
        },
        window: { confirm: () => { confirmCalls += 1; return confirmDecision; } },
        document: undefined,
    });
    vm.runInContext(
        extractDecl(smartCanvasJs, 'function nodeHasActiveRunningTask(') + '\n' +
        extractDecl(smartCanvasJs, 'function collectRunningNodesForDeletion(') + '\n' +
        extractDecl(smartCanvasJs, 'function confirmDeleteRunningNodes(') + '\n' +
        extractDecl(smartCanvasJs, 'async function requestDeleteNodes(') + '\n' +
        extractDecl(smartCanvasJs, 'async function requestDeleteNodeFromButton('),
        ctx
    );

    // Rejected confirmation must NOT delete or cancel
    const denied = await ctx.requestDeleteNodes(['n-run']);
    assert.equal(denied, false);
    assert.equal(confirmCalls, 1);
    assert.equal(cancelCalls, 0);
    assert.equal(ctx.nodes.length, 2);

    // Accepted confirmation deletes & cancels
    confirmDecision = true;
    const accepted = await ctx.requestDeleteNodes(['n-run']);
    assert.equal(accepted, true);
    assert.equal(confirmCalls, 2);
    assert.equal(cancelCalls, 1);
    assert.deepEqual(ctx.nodes.map(n => n.id), ['n-idle']);
});

test('failed tasks keep node & params, format JSON error summary, and render retry/detail UI', () => {
    const ctx = vm.createContext({
        nowMs: () => 5000,
        tr: k => k,
        escapeHtml: s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        escapeAttr: s => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;'),
    });
    vm.runInContext(
        extractDecl(smartCanvasJs, 'function formatTaskErrorSummary(') + '\n' +
        extractDecl(smartCanvasJs, 'function markSmartNodeFailed(') + '\n' +
        extractDecl(smartCanvasJs, 'function smartFailedNodeBodyHtml('),
        ctx
    );

    const node = {
        id: 'n-fail',
        type: 'smart-image',
        pending: 1,
        running: true,
        images: [],
        runPrompt: 'keep this prompt',
        runSettings: { model: 'seedream-v5-pro', resolution: '2k' },
    };
    const errObj = new Error(JSON.stringify({ detail: '上游生图额度不足，请检查余额后再试' }));
    ctx.markSmartNodeFailed(node, errObj, { action: 'generate' });

    assert.equal(node.pending, 0);
    assert.equal(node.running, false);
    assert.equal(node.runPrompt, 'keep this prompt');
    assert.equal(node.runSettings.model, 'seedream-v5-pro');
    assert.equal(node.taskError.summary, '上游生图额度不足，请检查余额后再试');
    assert.ok(node.taskError.message.includes('detail'));

    const html = ctx.smartFailedNodeBodyHtml(node, { width: 280, height: 190 });
    assert.ok(html.includes('生成失败'));
    assert.ok(html.includes('data-retry-failed-node="n-fail"'));
    assert.ok(html.includes('data-show-error-detail="n-fail"'));

    // Ensure runGeneration catch no longer deletes branchNode into tombstones
    const runGenBlock = extractDecl(smartCanvasJs, 'async function runGeneration(');
    assert.ok(runGenBlock.includes('markSmartNodeFailed(pendingNode'));
    assert.ok(!runGenBlock.includes('recordDeletedNodeIds([branchNode.id])'));
});

test('fitAllNodesViewport reserves left dock safe inset and loadCanvas invokes auto-fit', () => {
    const ctx = vm.createContext({
        nodes: [
            { id: 'n1', x: 0, y: 0, w: 400, h: 300 },
            { id: 'n2', x: 800, y: 400, w: 400, h: 300 },
        ],
        SMART_LOG_PREVIEW_NODE_ID: '__log__',
        shell: { clientWidth: 1280, clientHeight: 800, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }) },
        document: { getElementById: id => id === 'smartLeftDock' ? { getBoundingClientRect: () => ({ left: 16, right: 60, width: 44 }) } : null },
        viewport: { x: 0, y: 0, scale: 1 },
        nodeRect: n => ({ x: n.x, y: n.y, width: n.w, height: n.h }),
        safeScale: s => Math.max(0.05, Math.min(4, Number(s) || 1)),
        applyViewport: () => {},
        scheduleViewportOnlySave: () => {},
    });
    vm.runInContext(
        extractDecl(smartCanvasJs, 'function smartLeftDockSafeLeftInset(') + '\n' +
        extractDecl(smartCanvasJs, 'function fitAllNodesViewport('),
        ctx
    );
    ctx.fitAllNodesViewport({ save: false });
    const leftMostScreenX = ctx.viewport.x + 0 * ctx.viewport.scale;
    assert.ok(leftMostScreenX >= 84, `leftmost node screen x (${leftMostScreenX}) should clear left dock`);
    const loadCanvasBlock = extractDecl(smartCanvasJs, 'async function loadCanvas(');
    assert.ok(loadCanvasBlock.includes('fitAllNodesViewport({save:false})'));
});

test('RunningHub workflow id validation blocks "#" and UNDO_LIMIT + MiniMax undo + resize handle are wired', () => {
    const ctx = vm.createContext({});
    vm.runInContext(extractDecl(smartCanvasJs, 'function isValidRunningHubWorkflowId('), ctx);
    assert.equal(ctx.isValidRunningHubWorkflowId('#'), false);
    assert.equal(ctx.isValidRunningHubWorkflowId(''), false);
    assert.equal(ctx.isValidRunningHubWorkflowId('2084608321469898754'), true);

    assert.ok(smartCanvasJs.includes('const UNDO_LIMIT = 50;'));
    assert.ok(smartCanvasJs.includes('new SmartCanvasEngine.DiffUndoManager(UNDO_LIMIT)'));
    assert.ok(smartCanvasJs.includes("isSingleKeyShortcutBlocked(e.target)"));
    assert.ok(smartCanvasJs.includes("if(e.isComposing) return;"));
    assert.ok(!smartCanvasJs.includes("{ desc:'左 / 水平居中 / 右对齐', combos:[['alt', 'A'], ['H'], ['D']] }"));
    assert.ok(smartCanvasJs.includes("{ desc:'左 / 水平居中 / 右对齐', combos:[['alt', 'A'], ['alt', 'H'], ['alt', 'D']] }"));
    assert.ok(smartCanvasCss.includes('.image-node:not(.smart-group-member-node)') || smartCanvasCss.includes('.node-port {'));
    assert.ok(smartCanvasCss.includes('opacity:.28'));
});
