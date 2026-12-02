const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const rootDir = path.join(__dirname, '..');
const smartCanvasJs = fs.readFileSync(path.join(rootDir, 'static/js/smart-canvas.js'), 'utf8');
const smartCanvasAgentJs = fs.readFileSync(path.join(rootDir, 'static/js/smart-canvas-agent.js'), 'utf8');
const smartCanvasHtml = fs.readFileSync(path.join(rootDir, 'static/smart-canvas.html'), 'utf8');
const smartCanvasCss = fs.readFileSync(path.join(rootDir, 'static/css/smart-canvas.css'), 'utf8');

test('Shift+A arrange shortcut is not shadowed by single-key A asset toggle', () => {
    const keydownStart = smartCanvasJs.indexOf("window.addEventListener('keydown', e => {");
    assert.ok(keydownStart !== -1, 'global keydown listener should exist');
    const keydownEnd = smartCanvasJs.indexOf("window.addEventListener('keyup', e => {", keydownStart);
    const keydownBlock = smartCanvasJs.slice(keydownStart, keydownEnd !== -1 ? keydownEnd : keydownStart + 12000);

    const shiftABranch = keydownBlock.indexOf('arrangeSelectedSmartNodes();');
    const singleABranch = keydownBlock.indexOf('toggleAssetLibrary();');
    assert.ok(shiftABranch !== -1, 'Shift+A arrange branch should exist');
    assert.ok(singleABranch !== -1, 'single-key A asset toggle branch should exist');
    assert.ok(shiftABranch < singleABranch, 'Shift+A must be evaluated before single-key A');
    assert.ok(keydownBlock.includes('if(!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey){'), 'single-key block must require !e.shiftKey');
});

test('imageEditModal isolates background canvas shortcuts and handles undo/redo, brush size, modes, and compare', () => {
    const keydownStart = smartCanvasJs.indexOf("window.addEventListener('keydown', e => {");
    const keydownEnd = smartCanvasJs.indexOf("window.addEventListener('keyup', e => {", keydownStart);
    const keydownBlock = smartCanvasJs.slice(keydownStart, keydownEnd !== -1 ? keydownEnd : keydownStart + 12000);

    assert.ok(keydownBlock.includes("if(imageEditModal.classList.contains('open')){"), 'imageEditModal check must exist');
    assert.ok(keydownBlock.includes("if(imageEditMode === 'mask' || imageEditMode === 'brush') redoEditDrawing();"));
    assert.ok(keydownBlock.includes("if(imageEditMode === 'mask' || imageEditMode === 'brush') undoEditDrawing();"));
    assert.ok(keydownBlock.includes("else if(imageEditMode === 'grid' && gridCustomMode) undoGridCustomLine();"));
    assert.ok(keydownBlock.includes("adjustImageEditBrushSize(-6);"));
    assert.ok(keydownBlock.includes("adjustImageEditBrushSize(6);"));
    assert.ok(keydownBlock.includes("const modeMap = {'1':'preview','2':'crop','3':'outpaint','4':'mask','5':'brush','6':'resize','7':'grid'};"));
    assert.ok(keydownBlock.includes("togglePreviewCompare();"));
});

test('P0/P1/P2 shortcuts and macOS Option/Shift code matching are wired', () => {
    assert.ok(smartCanvasJs.includes("e.code === 'Digit1'") && smartCanvasJs.includes('fitAllNodesViewport();'));
    assert.ok(smartCanvasJs.includes("e.code === 'Digit2'") && smartCanvasJs.includes('focusSelectedSmartNodes();'));
    assert.ok(smartCanvasJs.includes("KeyA:'align-left'") && smartCanvasJs.includes("KeyH:'align-center-x'") && smartCanvasJs.includes("KeyD:'align-right'"));
    assert.ok(smartCanvasJs.includes("KeyW:'align-top'") && smartCanvasJs.includes("KeyV:'align-center-y'") && smartCanvasJs.includes("KeyS:'align-bottom'"));
    assert.ok(smartCanvasJs.includes("e.key === 'Enter'") && smartCanvasJs.includes('runGeneration()') && smartCanvasJs.includes('cascadeRunBtn.click()'));
    assert.ok(smartCanvasJs.includes("key === 'd' && !e.shiftKey") && smartCanvasJs.includes('duplicateSelectedSmartNodes()'));
    assert.ok(smartCanvasJs.includes("key === 'a' && !e.shiftKey") && smartCanvasJs.includes('selectAllSmartNodes()'));
    assert.ok(smartCanvasJs.includes("key === 'k'") && smartCanvasJs.includes('window.SmartCanvasAgentApi?.toggleOpen?.()'));
    assert.ok(smartCanvasJs.includes("e.code === 'Slash'") && smartCanvasJs.includes('toggleSmartCanvasShortcuts()'));
    assert.ok(smartCanvasJs.includes("createSmartNodeAtCursor('prompt')"));
    assert.ok(smartCanvasJs.includes('triggerSmartQuickUpload()'));
    assert.ok(smartCanvasJs.includes("createSmartNodeAtCursor('loop')"));
    assert.ok(smartCanvasJs.includes("createSmartNodeAtCursor('minimax')"));
    assert.ok(smartCanvasJs.includes('toggleSmartWorkflowTransferModal()'));
    assert.ok(smartCanvasJs.includes('toggleSmartCanvasLog()'));
    assert.ok(smartCanvasJs.includes('window.SmartCanvasAgentApi?.toggleNodeStarred'));
    assert.ok(smartCanvasJs.includes("e.key === 'F2'") && smartCanvasJs.includes('window.SmartCanvasAgentApi?.startRenameNode'));
    assert.ok(smartCanvasJs.includes('nudgeSelectedSmartNodes(dx, dy)'));
    assert.ok(smartCanvasJs.includes('resetSmartCanvasZoom()'));
    assert.ok(smartCanvasJs.includes('stepSmartCanvasZoom(1)') && smartCanvasJs.includes('stepSmartCanvasZoom(-1)'));
    assert.ok(smartCanvasJs.includes('if(e.shiftKey){\n                toggleSmartNodeSelection(id);'));
    assert.ok(smartCanvasJs.includes('ctrlGroup:Boolean(e.ctrlKey || e.metaKey)'));

    assert.ok(smartCanvasAgentJs.includes('window.SmartCanvasAgentApi = {'));
    assert.ok(smartCanvasAgentJs.includes('toggleOpen: () => setAgentOpen(!state.open)'));
    assert.ok(smartCanvasAgentJs.includes('toggleNodeStarred: nodeId => toggleNodeStarred(nodeId)'));
    assert.ok(smartCanvasAgentJs.includes('startRenameNode: nodeId =>'));
});

test('shortcuts modal HTML and CSS support centered wide 4-col layout, mini-icons, Win/Mac toggle, and collapsible drawer', () => {
    assert.ok(smartCanvasHtml.includes('id="shortcutOsWin"') && smartCanvasHtml.includes('id="shortcutOsMac"'));
    assert.ok(smartCanvasHtml.includes('id="shortcutExpandAllBtn"'));
    assert.ok(smartCanvasHtml.includes('id="smartShortcutLegend"'));
    assert.ok(smartCanvasHtml.includes('id="smartShortcutBody"'));
    assert.ok(smartCanvasHtml.includes('onclick="toggleSmartCanvasShortcuts()"'));
    assert.ok(smartCanvasHtml.includes('onclick="toggleSmartCanvasLog()"'));
    assert.ok(!smartCanvasHtml.includes('<div class="shortcut-panel" onclick="event.stopPropagation()">'), 'inline stopPropagation on .shortcut-panel must be removed so clicks reach JS listener');

    assert.ok(!smartCanvasCss.includes('studio-scale-managed .shortcut-panel'), '.shortcut-panel must not be affected by CSS zoom rule');
    assert.ok(smartCanvasCss.includes('.shortcut-modal { position:fixed; inset:0;'));
    assert.ok(smartCanvasCss.includes('.shortcut-cols-4'));
    assert.ok(smartCanvasCss.includes('.shortcut-cols-3'));
    assert.ok(smartCanvasCss.includes('.shortcut-icon-chip'));
    assert.ok(smartCanvasCss.includes('.shortcut-os-switch'));
    assert.ok(smartCanvasCss.includes('.shortcut-os-legend'));
    assert.ok(smartCanvasCss.includes('.shortcut-advanced-drawer.collapsed .shortcut-advanced-body { display:none; }'));
    assert.ok(smartCanvasCss.includes('.shortcut-expand-btn'));
});

test('Win/Mac key formatter, visual SVG mini-icons, and panel click delegation work in VM', () => {
    const start = smartCanvasJs.indexOf("const SMART_SHORTCUT_OS_KEY = 'smart_canvas_shortcut_os';");
    const end = smartCanvasJs.indexOf('function promptNodeBodyHtml(node){');
    assert.ok(start !== -1 && end !== -1 && end > start, 'shortcut data and panel block should exist');

    const snippet = smartCanvasJs.slice(start, end);
    assert.ok(!/\besc\s*\(/.test(snippet), 'shortcuts panel block must use escapeHtml(), not undefined esc()');

    const makeClassList = () => {
        const set = new Set();
        return {
            add: cls => set.add(cls),
            remove: cls => set.delete(cls),
            toggle: (cls, force) => {
                const next = typeof force === 'boolean' ? force : !set.has(cls);
                if(next) set.add(cls); else set.delete(cls);
                return next;
            },
            contains: cls => set.has(cls)
        };
    };
    const makeEl = () => {
        const listeners = {};
        return {
            classList: makeClassList(),
            attrs: {},
            textContent: '',
            innerHTML: '',
            scrollTop: 99,
            setAttribute(k, v){ this.attrs[k] = String(v); },
            addEventListener(type, fn){ listeners[type] = fn; },
            dispatchClick(target){
                let stopped = false;
                let prevented = false;
                listeners.click?.({
                    target,
                    stopPropagation(){ stopped = true; },
                    preventDefault(){ prevented = true; }
                });
                return { stopped, prevented };
            },
            querySelector(){ return null; }
        };
    };
    const advToggleBtn = makeEl();
    const advDrawer = makeEl();
    advDrawer.classList.add('collapsed');
    advDrawer.querySelector = sel => sel === '[data-shortcut-advanced-toggle]' ? advToggleBtn : null;

    const els = {
        shortcutOsWin: makeEl(),
        shortcutOsMac: makeEl(),
        smartShortcutLegend: makeEl(),
        smartShortcutBody: makeEl(),
        shortcutExpandAllBtn: makeEl(),
        smartShortcutAdvancedDrawer: advDrawer
    };
    const shortcutPanel = makeEl();
    const smartShortcutModal = makeEl();
    smartShortcutModal.querySelector = sel => sel === '.shortcut-panel' ? shortcutPanel : null;
    const smartShortcutToggle = makeEl();

    const sandbox = {
        navigator: { platform: 'Win32', userAgent: 'Windows NT 10.0' },
        localStorage: { getItem: () => null, setItem: () => {} },
        document: { getElementById: id => els[id] || null },
        smartShortcutModal,
        smartShortcutToggle,
        refreshIcons: () => {},
        escapeHtml: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    };
    vm.runInNewContext(
        `${snippet}\nthis.__exports = { SMART_SHORTCUT_COLUMNS, SMART_SHORTCUT_ADVANCED_COLUMNS, shortcutVisualIconSvg, formatShortcutKeyToken, shortcutLegendText, renderShortcutItemHtml, detectDefaultShortcutOs, openSmartCanvasShortcuts, closeSmartCanvasShortcuts, toggleSmartCanvasShortcuts, setShortcutOsMode };`,
        sandbox
    );

    const {
        SMART_SHORTCUT_COLUMNS,
        SMART_SHORTCUT_ADVANCED_COLUMNS,
        shortcutVisualIconSvg,
        formatShortcutKeyToken,
        shortcutLegendText,
        renderShortcutItemHtml,
        detectDefaultShortcutOs,
        openSmartCanvasShortcuts,
        closeSmartCanvasShortcuts,
        toggleSmartCanvasShortcuts
    } = sandbox.__exports;

    assert.equal(detectDefaultShortcutOs(), 'win');
    assert.equal(SMART_SHORTCUT_COLUMNS.length, 4);
    assert.equal(SMART_SHORTCUT_ADVANCED_COLUMNS.length, 3);

    // Visual mouse mini-icons render SVGs
    ['mouse-left', 'mouse-middle', 'mouse-right', 'mouse-wheel', 'mouse-dbl'].forEach(tok => {
        const svg = shortcutVisualIconSvg(tok);
        assert.ok(svg.startsWith('<svg ') && svg.includes('</svg>'), `${tok} should return SVG`);
    });

    // Win & Mac formatting
    assert.equal(formatShortcutKeyToken('mod', 'win'), 'Ctrl');
    assert.equal(formatShortcutKeyToken('alt', 'win'), 'Alt');
    assert.equal(formatShortcutKeyToken('shift', 'win'), 'Shift');
    assert.equal(formatShortcutKeyToken('enter', 'win'), 'Enter');
    assert.equal(formatShortcutKeyToken('del', 'win'), 'Del');
    assert.ok(shortcutLegendText('win').includes('Win'));

    assert.equal(formatShortcutKeyToken('mod', 'mac'), '⌘');
    assert.equal(formatShortcutKeyToken('alt', 'mac'), '⌥');
    assert.equal(formatShortcutKeyToken('shift', 'mac'), '⇧');
    assert.equal(formatShortcutKeyToken('enter', 'mac'), '↵');
    assert.equal(formatShortcutKeyToken('del', 'mac'), '⌫');
    assert.ok(shortcutLegendText('mac').includes('⌘ Command') && shortcutLegendText('mac').includes('⌥ Option'));

    const item = { desc: '运行当前节点', combos: [['mod', 'enter']] };
    assert.ok(renderShortcutItemHtml(item, 'win').includes('<kbd>Ctrl</kbd><kbd>Enter</kbd>'));
    assert.ok(renderShortcutItemHtml(item, 'mac').includes('<kbd>⌘</kbd><kbd>↵</kbd>'));

    // Opening panel resets scrollTop, sets open/active, renders 4-col grid + mini-icons + collapsed drawer
    openSmartCanvasShortcuts();
    assert.equal(smartShortcutModal.classList.contains('open'), true);
    assert.equal(smartShortcutToggle.classList.contains('active'), true);
    assert.equal(els.smartShortcutBody.scrollTop, 0);
    assert.ok(els.smartShortcutBody.innerHTML.includes('shortcut-cols-4'));
    assert.ok(els.smartShortcutBody.innerHTML.includes('shortcut-icon-chip'));
    assert.ok(els.smartShortcutBody.innerHTML.includes('<kbd>Ctrl</kbd><kbd>Enter</kbd>'));
    assert.equal(els.shortcutExpandAllBtn.textContent, '展开更多');

    // Simulate clicking Mac button inside .shortcut-panel
    const macClickRes = shortcutPanel.dispatchClick({
        closest: sel => sel === '[data-shortcut-os]' ? { dataset: { shortcutOs: 'mac' } } : null
    });
    assert.equal(macClickRes.stopped, true);
    assert.equal(macClickRes.prevented, true);
    assert.equal(els.shortcutOsMac.classList.contains('active'), true);
    assert.ok(els.smartShortcutBody.innerHTML.includes('<kbd>⌘</kbd><kbd>↵</kbd>'));

    // Simulate clicking Win button back
    shortcutPanel.dispatchClick({
        closest: sel => sel === '[data-shortcut-os]' ? { dataset: { shortcutOs: 'win' } } : null
    });
    assert.equal(els.shortcutOsWin.classList.contains('active'), true);
    assert.ok(els.smartShortcutBody.innerHTML.includes('<kbd>Ctrl</kbd><kbd>Enter</kbd>'));

    // Simulate clicking 展开更多 / advanced drawer toggle
    shortcutPanel.dispatchClick({
        closest: sel => sel === '#shortcutExpandAllBtn' ? els.shortcutExpandAllBtn : null
    });
    assert.equal(advDrawer.classList.contains('collapsed'), false);
    assert.equal(els.shortcutExpandAllBtn.textContent, '收起更多');

    shortcutPanel.dispatchClick({
        closest: sel => sel === '[data-shortcut-advanced-toggle]' ? advToggleBtn : null
    });
    assert.equal(advDrawer.classList.contains('collapsed'), true);
    assert.equal(els.shortcutExpandAllBtn.textContent, '展开更多');

    toggleSmartCanvasShortcuts();
    assert.equal(smartShortcutModal.classList.contains('open'), false);
    closeSmartCanvasShortcuts();
    assert.equal(smartShortcutModal.classList.contains('open'), false);
});
