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

    // Strict LibTV-style below-node anchoring: never clamp to viewport edges and never flip above node
    ctx.viewport = { x: 0, y: 0, scale: 0.45 };
    ctx.positionComposerForNode({ id: 'n-left', x: -100, y: 1400, w: 300, h: 200 });
    const sLeft = Number(composerEl.dataset.composerScale);
    const gapLeft = Math.round(Math.max(8, Math.min(14, 12 * sLeft)));
    const anchorLeftX = (-100 + 300 / 2) * 0.45;
    const anchorLeftBottom = (1400 + 200) * 0.45;
    const leftVal = parseInt(composerStyle.left, 10);
    const topVal = parseInt(composerStyle.top, 10);
    assert.equal(leftVal, Math.round(anchorLeftX - 460 / 2), 'left-edge node composer must stay centered on node without dock clamping');
    assert.ok(leftVal < 0, `expected negative left when node is near left edge, got ${leftVal}`);
    assert.equal(topVal, Math.round(anchorLeftBottom + gapLeft), 'bottom-edge node composer must stay strictly below node without flipping');
    assert.ok(topVal > anchorLeftBottom, `expected top (${topVal}) > node bottom (${anchorLeftBottom})`);

    ctx.positionComposerForNode({ id: 'n-right', x: 2900, y: 200, w: 300, h: 200 });
    const sRight = Number(composerEl.dataset.composerScale);
    const visWRight = 460 * sRight;
    const anchorRightX = (2900 + 300 / 2) * 0.45;
    const rightVal = parseInt(composerStyle.left, 10);
    const visualRight = rightVal + 460 / 2 + visWRight / 2;
    assert.equal(rightVal, Math.round(anchorRightX - 460 / 2), 'right-edge node composer must not clamp to viewport right edge');
    assert.ok(visualRight > 1280, `visualRight (${visualRight}) should extend off-screen with its node`);

    // Panning far off-screen moves composer 1:1 with its node across image, video, empty, and group node sizes
    const panNodes = [
        { id: 'img-node', x: 320, y: 240, w: 440, h: 440 },
        { id: 'video-node', x: 640, y: 180, w: 480, h: 270 },
        { id: 'empty-node', x: 120, y: 420, w: 280, h: 200 },
        { id: 'group-node', x: 960, y: 310, w: 720, h: 520 },
    ];
    for (const pNode of panNodes) {
        ctx.viewport = { x: 120, y: 90, scale: 0.72 };
        ctx.positionComposerForNode(pNode);
        const beforeLeft = parseInt(composerStyle.left, 10);
        const beforeTop = parseInt(composerStyle.top, 10);
        const sPan = Number(composerEl.dataset.composerScale);
        const gapPan = Math.round(Math.max(8, Math.min(14, 12 * sPan)));
        const beforeAnchorX = ctx.viewport.x + (pNode.x + pNode.w / 2) * ctx.viewport.scale;
        const beforeAnchorBottom = ctx.viewport.y + (pNode.y + pNode.h) * ctx.viewport.scale;
        assert.ok(Math.abs((beforeLeft + 460 / 2) - beforeAnchorX) <= 1);
        assert.equal(beforeTop - Math.round(beforeAnchorBottom), gapPan);

        ctx.viewport = { x: 120 - 1600, y: 90 - 1200, scale: 0.72 };
        ctx.positionComposerForNode(pNode);
        const afterLeft = parseInt(composerStyle.left, 10);
        const afterTop = parseInt(composerStyle.top, 10);
        assert.ok(Math.abs((afterLeft - beforeLeft) - (-1600)) <= 1, `pan X delta mismatch for ${pNode.id}`);
        assert.ok(Math.abs((afterTop - beforeTop) - (-1200)) <= 1, `pan Y delta mismatch for ${pNode.id}`);
        assert.ok(afterLeft < -400 && afterTop < -400, `composer for ${pNode.id} must leave viewport when panned away`);
    }

    // CSS stacking order: .composer (z-index:7) sits above #smartTitle (z-index:6) and below HUD chrome (>=8)
    assert.match(smartCanvasCss, /\.smart-title\s*\{[^}]*z-index:6\b/);
    assert.match(smartCanvasCss, /\.composer\s*\{[^}]*z-index:7\b/);
});

test('classifyCanvasWheelEvent uses deterministic mouse mode by default and explicit trackpad mode when toggled', () => {
    const ctx = vm.createContext({});
    vm.runInContext(
        extractDecl(smartCanvasJs, 'const SMART_WHEEL_MODE_KEY =') + '\n' +
        extractDecl(smartCanvasJs, 'function resolveInitialSmartWheelMode(') + '\n' +
        extractDecl(smartCanvasJs, 'function classifyCanvasWheelEvent('),
        ctx
    );

    assert.equal(vm.runInContext('SMART_WHEEL_MODE_KEY', ctx), 'smart_canvas_wheel_mode_v1');
    assert.equal(ctx.resolveInitialSmartWheelMode({ getItem: () => null }), 'mouse');
    assert.equal(ctx.resolveInitialSmartWheelMode({ getItem: () => 'mouse' }), 'mouse');
    assert.equal(ctx.resolveInitialSmartWheelMode({ getItem: () => 'trackpad' }), 'trackpad');
    assert.match(smartCanvasHtml, /id="smartWheelModeToggleBtn"[^>]*data-dock-action="wheel-mode"/);

    // Pinch zooms in both modes
    const pinchMouse = ctx.classifyCanvasWheelEvent({ ctrlKey: true, deltaX: 0, deltaY: -12, deltaMode: 0 }, { wheelMode: 'mouse' });
    assert.equal(pinchMouse.action, 'zoom');
    assert.equal(pinchMouse.isPinch, true);
    const pinchTrackpad = ctx.classifyCanvasWheelEvent({ metaKey: true, deltaX: 0, deltaY: 16, deltaMode: 0 }, { wheelMode: 'trackpad' });
    assert.equal(pinchTrackpad.action, 'zoom');
    assert.equal(pinchTrackpad.isPinch, true);

    // Default mouse mode ALWAYS zooms for vertical wheel deltas (small, fractional, or discrete)
    for (const dy of [12, -24, 66.67, 120]) {
        const res = ctx.classifyCanvasWheelEvent({ deltaX: 0, deltaY: dy, deltaMode: 0 }, { wheelMode: 'mouse', lastTrackpadPanAt: Date.now() });
        assert.equal(res.action, 'zoom', `mouse mode must zoom for deltaY=${dy}`);
        assert.equal(res.isPinch, false);
    }
    // Slight diagonal mouse wheel still zooms in mouse mode
    const diagMouse = ctx.classifyCanvasWheelEvent({ deltaX: 4, deltaY: 50, deltaMode: 0 }, { wheelMode: 'mouse' });
    assert.equal(diagMouse.action, 'zoom');
    // Pure horizontal tilt wheel pans horizontally
    const horizMouse = ctx.classifyCanvasWheelEvent({ deltaX: 30, deltaY: 0, deltaMode: 0 }, { wheelMode: 'mouse' });
    assert.equal(horizMouse.action, 'pan');
    assert.equal(horizMouse.dx, 30);

    // Explicit trackpad mode pans for two-finger scrolls including discrete-looking vertical deltas
    const twoFingerPan = ctx.classifyCanvasWheelEvent({ deltaX: 18, deltaY: 24, deltaMode: 0 }, { wheelMode: 'trackpad' });
    assert.equal(twoFingerPan.action, 'pan');
    assert.equal(twoFingerPan.dx, 18);
    assert.equal(twoFingerPan.dy, 24);
    assert.equal(twoFingerPan.isTrackpad, true);

    const trackpadVertical = ctx.classifyCanvasWheelEvent({ deltaX: 0, deltaY: 120, deltaMode: 0, wheelDeltaY: -120 }, { wheelMode: 'trackpad' });
    assert.equal(trackpadVertical.action, 'pan');
    assert.equal(trackpadVertical.dy, 120);

    // Line-mode mouse wheel zooms in both modes
    const lineWheel = ctx.classifyCanvasWheelEvent({ deltaX: 0, deltaY: -3, deltaMode: 1 }, { wheelMode: 'mouse' });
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

function makeMockElement({ classes = [], id = '', dataset = {}, attrs = {}, parent = null, metrics = {} } = {}) {
    const classSet = new Set(classes);
    const el = {
        id,
        dataset: { ...dataset },
        parentElement: parent,
        scrollTop: Number(metrics.scrollTop || 0),
        scrollLeft: Number(metrics.scrollLeft || 0),
        scrollHeight: Number(metrics.scrollHeight || 0),
        clientHeight: Number(metrics.clientHeight || 0),
        scrollWidth: Number(metrics.scrollWidth || 0),
        clientWidth: Number(metrics.clientWidth || 0),
        classList: {
            contains: cls => classSet.has(cls),
            add: cls => classSet.add(cls),
            remove: cls => classSet.delete(cls),
            toggle: (cls, force) => {
                const next = typeof force === 'boolean' ? force : !classSet.has(cls);
                if (next) classSet.add(cls);
                else classSet.delete(cls);
                return next;
            },
        },
        matches(selector) {
            return selector.split(',').some(raw => {
                const s = raw.trim();
                if (!s) return false;
                if (s === '[data-thumb-scroll]') return 'thumbScroll' in el.dataset;
                if (s === '[contenteditable="true"]') return attrs.contenteditable === 'true' || attrs.contentEditable === 'true';
                if (s === 'textarea:not(.prompt-node-text)') return attrs.tagName === 'textarea' && !classSet.has('prompt-node-text');
                if (s === '.prompt-node-llm textarea') return attrs.tagName === 'textarea' && Boolean(el.parentElement?.closest?.('.prompt-node-llm'));
                if (/^[a-z]+$/i.test(s)) return (attrs.tagName || '').toLowerCase() === s.toLowerCase();
                if (s.startsWith('#')) return el.id === s.slice(1);
                if (s.startsWith('.')) return classSet.has(s.slice(1));
                return false;
            });
        },
        closest(selector) {
            let cur = el;
            while (cur) {
                if (cur.matches(selector)) return cur;
                cur = cur.parentElement || null;
            }
            return null;
        },
    };
    return el;
}

test('default drag mode restores pan via v2 storage key and aligns HTML/CSS/shortcuts', () => {
    const legacyOnlyStore = {
        getItem: key => (key === 'smart_canvas_drag_mode' ? 'select' : null),
    };
    const explicitSelectStore = {
        getItem: key => (key === 'smart_canvas_drag_mode_v2' ? 'select' : null),
    };
    const emptyStore = { getItem: () => null };

    const ctx = vm.createContext({});
    vm.runInContext(
        extractDecl(smartCanvasJs, 'const SMART_DRAG_MODE_KEY =') + '\n' +
        extractDecl(smartCanvasJs, 'function resolveInitialSmartDragMode('),
        ctx
    );

    assert.equal(vm.runInContext('SMART_DRAG_MODE_KEY', ctx), 'smart_canvas_drag_mode_v2');
    assert.equal(ctx.resolveInitialSmartDragMode(emptyStore), 'pan');
    assert.equal(ctx.resolveInitialSmartDragMode(legacyOnlyStore), 'pan');
    assert.equal(ctx.resolveInitialSmartDragMode(explicitSelectStore), 'select');

    assert.match(smartCanvasHtml, /id="smartDragModeToggleBtn"[^>]*class="smart-left-dock-btn active"[^>]*aria-pressed="true"/);
    assert.ok(smartCanvasHtml.includes('<span class="smart-left-dock-label">平移</span>'));
    assert.ok(smartCanvasCss.includes('.shell[data-drag-mode="pan"] .image-node:not(.selected)'));
    assert.ok(smartCanvasJs.includes('默认拖动画布（空白 / 未选中节点）'));
});

test('resolveSmartCanvasPanMousedown pans on unselected nodes/thumbs and composer blank area, moves only selected nodes, and suppresses click after pan', () => {
    const ctx = vm.createContext({
        isEditableTarget: () => false,
        isNodeSelected: () => false,
    });
    vm.runInContext(
        extractDecl(smartCanvasJs, 'const SMART_CANVAS_PAN_OVERLAY_SELECTOR =') + '\n' +
        extractDecl(smartCanvasJs, 'function resolveSmartCanvasPanMousedown('),
        ctx
    );

    const unselectedGroup = makeMockElement({ classes: ['image-node', 'smart-group-node'], dataset: { id: 'g1' } });
    const groupList = makeMockElement({ classes: ['smart-group-list'], parent: unselectedGroup });
    const unselectedThumb = makeMockElement({ classes: ['thumb-item'], parent: groupList });
    const unselectedThumbImg = makeMockElement({ attrs: { tagName: 'img' }, parent: unselectedThumb });
    const unselectedDeleteBtn = makeMockElement({ classes: ['mini-x', 'image-delete'], attrs: { tagName: 'button' }, parent: unselectedGroup });

    const selectedIds = new Set(['g1']);
    const isNodeSelected = id => selectedIds.has(id);

    // Unselected node / group / thumb pans canvas on single left-drag
    assert.deepEqual(
        { ...ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: unselectedThumbImg }, { dragMode: 'pan', isNodeSelected: () => false }) },
        { fromNode: true, fromComposer: false }
    );
    assert.deepEqual(
        { ...ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: groupList }, { dragMode: 'pan', isNodeSelected: () => false }) },
        { fromNode: true, fromComposer: false }
    );
    // Double-clicking a thumb on an unselected node allows preview instead of panning
    assert.equal(
        ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 2, target: unselectedThumbImg }, { dragMode: 'pan', isNodeSelected: () => false }),
        null
    );
    // Node control buttons inside unselected node are never hijacked for pan
    assert.equal(
        ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: unselectedDeleteBtn }, { dragMode: 'pan', isNodeSelected: () => false }),
        null
    );

    // Selected node / group does NOT pan on plain left-drag (so beginNodeDrag moves it)
    assert.equal(
        ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: groupList }, { dragMode: 'pan', isNodeSelected }),
        null
    );
    // Space + left-drag still force-pans even over selected node
    assert.deepEqual(
        { ...ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: groupList }, { dragMode: 'pan', isSpaceKeyDown: true, isNodeSelected }) },
        { fromNode: true, fromComposer: false }
    );

    // #composer blank area pans canvas, while interactive controls stay usable
    const composer = makeMockElement({ id: 'composer', classes: ['composer'] });
    const composerCard = makeMockElement({ classes: ['composer-card'], parent: composer });
    const composerHead = makeMockElement({ classes: ['composer-head'], parent: composerCard });
    const promptInput = makeMockElement({ id: 'promptInput', classes: ['prompt-input'], attrs: { contenteditable: 'true' }, parent: composerCard });
    const runBtn = makeMockElement({ id: 'runBtn', classes: ['run-btn'], attrs: { tagName: 'button' }, parent: composerCard });
    const runBtnLabel = makeMockElement({ classes: ['run-btn-label'], attrs: { tagName: 'span' }, parent: runBtn });
    const smartCtrl = makeMockElement({ classes: ['smart-control'], parent: composerCard });
    const promptResize = makeMockElement({ id: 'promptResize', classes: ['prompt-resize'], parent: composerCard });
    const composerResize = makeMockElement({ id: 'composerResize', classes: ['composer-resize'], parent: composerCard });
    const ctxBadge = makeMockElement({ classes: ['composer-context-badge'], parent: composerHead });

    assert.deepEqual(
        { ...ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: composerCard }, { dragMode: 'pan', isNodeSelected }) },
        { fromNode: false, fromComposer: true }
    );
    assert.deepEqual(
        { ...ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: composerHead }, { dragMode: 'pan', isNodeSelected }) },
        { fromNode: false, fromComposer: true }
    );
    for (const interactive of [promptInput, runBtnLabel, smartCtrl, promptResize, composerResize, ctxBadge]) {
        assert.equal(
            ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: interactive }, { dragMode: 'pan', isNodeSelected }),
            null
        );
    }

    // Real overlays never trigger pan
    const assetPanel = makeMockElement({ id: 'assetPanel', classes: ['asset-panel'] });
    assert.equal(
        ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: assetPanel }, { dragMode: 'pan' }),
        null
    );

    // Lane header (.smart-iter-lane-header) yields plain left-click to whole-group drag, but Space/middle still force-pan
    const laneHeader = makeMockElement({ classes: ['smart-iter-lane-header'] });
    assert.equal(
        ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: laneHeader }, { dragMode: 'pan' }),
        null
    );
    assert.deepEqual(
        { ...ctx.resolveSmartCanvasPanMousedown({ button: 1, detail: 1, target: laneHeader }, { dragMode: 'pan' }) },
        { fromNode: false, fromComposer: false }
    );
    assert.deepEqual(
        { ...ctx.resolveSmartCanvasPanMousedown({ button: 0, detail: 1, target: laneHeader }, { dragMode: 'pan', isSpaceKeyDown: true }) },
        { fromNode: false, fromComposer: false }
    );

    // Passive video fallback (<video data-video-fallback="1">) stays draggable/pannable, while active player controls stay interactive
    const videoNode = makeMockElement({ classes: ['image-node'], dataset: { id: 'v1' } });
    const fallbackVideo = makeMockElement({ attrs: { tagName: 'video' }, dataset: { videoFallback: '1' }, parent: videoNode });
    const activeVideo = makeMockElement({ attrs: { tagName: 'video' }, dataset: { inlineVideoActive: '1' }, parent: videoNode });
    assert.equal(
        smartCanvasJs.includes('video[data-inline-video-active="1"],.smart-video-play'),
        true
    );
    assert.ok(fallbackVideo.dataset.videoFallback === '1' && activeVideo.dataset.inlineVideoActive === '1');

    // window.onmouseup suppresses both node & image clicks after panning, and suppresses shell click from composer
    const mouseupStart = smartCanvasJs.indexOf('window.onmouseup = e => {');
    const mouseupEnd = smartCanvasJs.indexOf('\nfunction classifyCanvasWheelEvent(', mouseupStart);
    assert.ok(mouseupStart !== -1 && mouseupEnd > mouseupStart);
    const mouseupCtx = vm.createContext({
        window: {},
        document: { body: { classList: { remove: () => {} } } },
        shell: { classList: { remove: () => {} } },
        connectionEraseState: null,
        portDragState: null,
        dragState: null,
        promptResizeState: null,
        selectionState: null,
        previewCompareDrag: false,
        panoramaState: { drag: null },
        previewPanDrag: null,
        imageEditPanDrag: null,
        cropDrag: null,
        resizeState: null,
        llmInstructionResizeState: null,
        promptSplitResizeState: null,
        thumbDragState: null,
        smartMinimapDrag: false,
        panState: { fromNode: true, fromComposer: false },
        didPan: true,
        suppressNodeClickUntil: 0,
        suppressImageClickUntil: 0,
        suppressShellClickUntil: 0,
        scheduleViewportVirtualization: () => {},
        scheduleViewportOnlySave: () => {},
        setTimeout: fn => fn(),
    });
    vm.runInContext(smartCanvasJs.slice(mouseupStart, mouseupEnd), mouseupCtx);
    mouseupCtx.window.onmouseup({ clientX: 100, clientY: 100 });
    assert.ok(mouseupCtx.suppressNodeClickUntil > Date.now() - 50, 'moved pan must set suppressNodeClickUntil');
    assert.ok(mouseupCtx.suppressImageClickUntil > Date.now() - 50, 'moved pan must set suppressImageClickUntil');
    assert.ok(mouseupCtx.suppressShellClickUntil > Date.now() - 50, 'moved pan must set suppressShellClickUntil');

    // Click without drag inside composer must suppress shell click so selection is kept
    mouseupCtx.panState = { fromNode: false, fromComposer: true };
    mouseupCtx.didPan = false;
    mouseupCtx.suppressNodeClickUntil = 0;
    mouseupCtx.suppressImageClickUntil = 0;
    mouseupCtx.suppressShellClickUntil = 0;
    mouseupCtx.window.onmouseup({ clientX: 100, clientY: 100 });
    assert.equal(mouseupCtx.suppressNodeClickUntil, 0);
    assert.equal(mouseupCtx.suppressImageClickUntil, 0);
    assert.ok(mouseupCtx.suppressShellClickUntil > Date.now() - 50, 'composer click without pan must keep selection');
});

test('canElementConsumeCanvasWheel locks composer and overflowing scrollers at boundaries while allowing canvas wheel over groups', () => {
    const ctx = vm.createContext({});
    vm.runInContext(
        extractDecl(smartCanvasJs, 'const SMART_CANVAS_WHEEL_BLOCK_SELECTOR =') + '\n' +
        extractDecl(smartCanvasJs, 'function isScrollContainerOverflowing(') + '\n' +
        extractDecl(smartCanvasJs, 'function canScrollContainerInWheelDirection(') + '\n' +
        extractDecl(smartCanvasJs, 'function canElementConsumeCanvasWheel('),
        ctx
    );

    const composer = makeMockElement({ id: 'composer', classes: ['composer'] });
    const composerHead = makeMockElement({ classes: ['composer-head'], parent: composer });
    const groupNode = makeMockElement({ classes: ['image-node', 'smart-group-node'] });
    const groupList = makeMockElement({ classes: ['smart-group-list'], parent: groupNode });
    const thumbItem = makeMockElement({ classes: ['thumb-item'], parent: groupList });

    // Spec 3A: entire #composer popup card blocks canvas wheel/zoom
    assert.equal(ctx.canElementConsumeCanvasWheel(composerHead, { deltaX: 15, deltaY: 20 }), true);
    assert.equal(ctx.canElementConsumeCanvasWheel(composerHead, { ctrlKey: true, deltaX: 0, deltaY: -30 }), true);

    // Non-scrolling smart-group still yields wheel to canvas
    assert.equal(ctx.canElementConsumeCanvasWheel(groupList, { deltaX: -12, deltaY: 30 }), false);
    assert.equal(ctx.canElementConsumeCanvasWheel(thumbItem, { deltaX: 0, deltaY: 24 }), false);

    // #promptInput ALWAYS stops wheel inside the box (even non-overflowing or at top/bottom boundary)
    const compactPrompt = makeMockElement({
        id: 'promptInput',
        classes: ['prompt-input'],
        parent: composer,
        metrics: { clientHeight: 80, scrollHeight: 80, scrollTop: 0 },
    });
    assert.equal(ctx.canElementConsumeCanvasWheel(compactPrompt, { deltaX: 0, deltaY: 20 }), true);

    const overflowingPrompt = makeMockElement({
        id: 'promptInput',
        classes: ['prompt-input'],
        parent: composer,
        metrics: { clientHeight: 80, scrollHeight: 240, scrollTop: 0 },
    });
    assert.equal(ctx.canElementConsumeCanvasWheel(overflowingPrompt, { deltaX: 0, deltaY: 24 }), true);
    assert.equal(ctx.canElementConsumeCanvasWheel(overflowingPrompt, { deltaX: 0, deltaY: -24 }), true);
    assert.equal(ctx.canElementConsumeCanvasWheel(overflowingPrompt, { deltaX: 30, deltaY: 0 }), true);
    overflowingPrompt.scrollTop = 160;
    assert.equal(ctx.canElementConsumeCanvasWheel(overflowingPrompt, { deltaX: 0, deltaY: 24 }), true);
    assert.equal(ctx.canElementConsumeCanvasWheel(overflowingPrompt, { deltaX: 0, deltaY: -24 }), true);

    // Standalone prompt node text locks wheel even outside #composer
    const promptNodeText = makeMockElement({
        classes: ['prompt-node-text'],
        parent: groupNode,
        metrics: { clientHeight: 120, scrollHeight: 260, scrollTop: 0 },
    });
    assert.equal(ctx.canElementConsumeCanvasWheel(promptNodeText, { deltaX: 0, deltaY: -24 }), true);

    // Overflowing thumb grid locks wheel even at top/bottom boundary so it never leaks to canvas
    const thumbGrid = makeMockElement({
        classes: ['thumb-grid'],
        dataset: { thumbScroll: '1' },
        parent: groupNode,
        metrics: { clientHeight: 200, scrollHeight: 420, scrollTop: 0 },
    });
    const gridItem = makeMockElement({ classes: ['thumb-item'], parent: thumbGrid });
    assert.equal(ctx.canElementConsumeCanvasWheel(gridItem, { deltaX: 0, deltaY: 18 }), true);
    assert.equal(ctx.canElementConsumeCanvasWheel(gridItem, { deltaX: 0, deltaY: -18 }), true);

    // Thumb grid with overflow-x: hidden must ignore subpixel scrollWidth > clientWidth
    const hiddenXCtx = vm.createContext({
        getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'auto' }),
    });
    vm.runInContext(
        extractDecl(smartCanvasJs, 'const SMART_CANVAS_WHEEL_BLOCK_SELECTOR =') + '\n' +
        extractDecl(smartCanvasJs, 'function isScrollContainerOverflowing(') + '\n' +
        extractDecl(smartCanvasJs, 'function canScrollContainerInWheelDirection(') + '\n' +
        extractDecl(smartCanvasJs, 'function canElementConsumeCanvasWheel('),
        hiddenXCtx
    );
    const nonScrollingThumbGrid = makeMockElement({
        classes: ['thumb-grid'],
        dataset: { thumbScroll: '1' },
        parent: groupNode,
        metrics: { clientHeight: 160, scrollHeight: 160, clientWidth: 326, scrollWidth: 328, scrollTop: 0, scrollLeft: 0 },
    });
    const nonScrollingGridItem = makeMockElement({ classes: ['thumb-item'], parent: nonScrollingThumbGrid });
    assert.equal(hiddenXCtx.canElementConsumeCanvasWheel(nonScrollingGridItem, { deltaX: 25, deltaY: 35 }), false);
    assert.equal(hiddenXCtx.canElementConsumeCanvasWheel(nonScrollingGridItem, { deltaX: 25, deltaY: 0 }), false);

    // Pinch zoom (ctrlKey / metaKey) over non-blocking groups/nodes still reaches canvas
    for (const target of [groupList, gridItem]) {
        assert.equal(ctx.canElementConsumeCanvasWheel(target, { ctrlKey: true, deltaX: 0, deltaY: -30 }), false);
        assert.equal(ctx.canElementConsumeCanvasWheel(target, { metaKey: true, deltaX: 0, deltaY: 30 }), false);
    }

    // Blocking modals/popovers/sidebars/composer still intercept wheel (both pan & pinch)
    for (const selClass of ['composer', 'asset-panel', 'shortcut-modal', 'smart-popover', 'mention-picker', 'sa-panel', 'sa-outline-panel']) {
        const panel = makeMockElement({ classes: [selClass] });
        assert.equal(ctx.canElementConsumeCanvasWheel(panel, { deltaX: 0, deltaY: 24 }), true);
        assert.equal(ctx.canElementConsumeCanvasWheel(panel, { ctrlKey: true, deltaX: 0, deltaY: -24 }), true);
    }

    // Verify inner wheel listeners stop propagation cleanly at boundaries
    assert.ok(smartCanvasJs.includes('if(isScrollContainerOverflowing(scroller)) e.stopPropagation();'));
    assert.ok(smartCanvasJs.includes('el.addEventListener(\'wheel\', e => {\n        e.stopPropagation();'));
});

test('lineage focus darkens unrelated nodes opaquely and swimlane headers expose draggable lane node ids', () => {
    assert.doesNotMatch(smartCanvasCss, /\.world\.has-lineage-focus \.image-node[^{]*\{[^}]*opacity:\.58/);
    assert.match(smartCanvasCss, /\.world\.has-lineage-focus \.image-node:not\(\.selected\):not\(\.is-lineage-ancestor\):not\(\.is-lineage-descendant\):not\(\.is-lineage-member\)\s*\{\s*opacity:1;\s*filter:brightness\(\.64\)/);
    assert.match(smartCanvasCss, /\.theme-dark \.world\.has-lineage-focus \.image-node:not\(\.selected\):not\(\.is-lineage-ancestor\):not\(\.is-lineage-descendant\):not\(\.is-lineage-member\)\s*\{\s*opacity:1;\s*filter:brightness\(\.44\)/);
    assert.match(smartCanvasCss, /\.smart-iter-lane-header\s*\{[^}]*pointer-events:auto;[^}]*cursor:grab;/);
    assert.match(smartCanvasJs, /el\.classList\.toggle\('is-lineage-member',\s*isMember\)/);
    assert.match(smartCanvasJs, /data-lane-node-ids="\$\{laneNodeIdsAttr\}"/);
    const engineSrc = fs.readFileSync(path.join(ROOT, 'static/js/smart-canvas-engine.js'), 'utf8');
    assert.ok(engineSrc.includes('nodeIds: comp.map(n => n.id)'));
});

test('computePreviewMediaFitSize fits portrait and landscape videos inside stage without clipping', () => {
    const ctx = vm.createContext({});
    vm.runInContext(extractDecl(smartCanvasJs, 'function computePreviewMediaFitSize('), ctx);

    const p1 = ctx.computePreviewMediaFitSize(720, 1280, 1032, 590, true);
    assert.ok(p1.height <= 590 && p1.width <= 1032, `720x1280 overflowed 1032x590: ${JSON.stringify(p1)}`);
    assert.ok(Math.abs(p1.width / p1.height - 720 / 1280) < 0.01);

    const p2 = ctx.computePreviewMediaFitSize(1080, 1920, 1400, 804, true);
    assert.ok(p2.height <= 804 && p2.width <= 1400, `1080x1920 overflowed 1400x804: ${JSON.stringify(p2)}`);
    assert.ok(Math.abs(p2.width / p2.height - 1080 / 1920) < 0.01);

    const l1 = ctx.computePreviewMediaFitSize(1920, 1080, 900, 600, true);
    assert.ok(l1.width <= 900 && l1.height <= 600, `1920x1080 overflowed 900x600: ${JSON.stringify(l1)}`);
    assert.ok(Math.abs(l1.width / l1.height - 1920 / 1080) < 0.01);

    assert.equal(ctx.computePreviewMediaFitSize(0, 1280, 900, 600, true), null);

    assert.match(smartCanvasCss, /\.preview-stage img,\.preview-stage video\s*\{[^}]*max-width:100%;[^}]*max-height:100%;[^}]*object-fit:contain;/);
    assert.match(smartCanvasCss, /\.media-video-card video,\.media-video-card img\[data-preview-kind="video"\]\s*\{[^}]*object-fit:contain;/);
});
