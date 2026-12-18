const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const STATIC_DIR = path.join(ROOT, 'static');

const HTML_FILES = fs.readdirSync(STATIC_DIR)
    .filter(name => name.endsWith('.html'))
    .sort();

test('tokens.css defines unified dark surface, single accent, typography >= 11px, 4 radius tiers, and 6px scrollbar', () => {
    const tokensCss = fs.readFileSync(path.join(STATIC_DIR, 'css/tokens.css'), 'utf8');
    assert.ok(tokensCss.includes('--ds-bg: #0e0f12'));
    assert.ok(tokensCss.includes('--ds-accent:'));
    assert.ok(tokensCss.includes('--ds-text-xs: 11px'));
    assert.ok(tokensCss.includes('--ds-radius-sm:'));
    assert.ok(tokensCss.includes('--ds-radius-md:'));
    assert.ok(tokensCss.includes('--ds-radius-lg:'));
    assert.ok(tokensCss.includes('--ds-radius-pill:'));
    assert.ok(tokensCss.includes('--ds-scrollbar-size: 6px'));
});

test('all 13 static HTML pages link tokens.css and use unified page titles', () => {
    assert.equal(HTML_FILES.length, 13);
    HTML_FILES.forEach(file => {
        const html = fs.readFileSync(path.join(STATIC_DIR, file), 'utf8');
        assert.ok(html.includes('/static/css/tokens.css'), `${file} must link /static/css/tokens.css`);
        const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
        assert.ok(titleMatch, `${file} must contain <title>`);
        assert.ok(titleMatch[1].includes('本地无限画布'), `${file} title should include 本地无限画布, got: ${titleMatch[1]}`);
    });
});

test('dark background across CSS files aligns to #0e0f12 without legacy #000000/#1e1f23 overrides', () => {
    const canvasListCss = fs.readFileSync(path.join(STATIC_DIR, 'css/canvas-list.css'), 'utf8');
    const unifiedCss = fs.readFileSync(path.join(STATIC_DIR, 'css/studio-unified.css'), 'utf8');
    const smartCanvasCss = fs.readFileSync(path.join(STATIC_DIR, 'css/smart-canvas.css'), 'utf8');
    assert.ok(!canvasListCss.includes('background: #000000 !important'), 'canvas-list.css must not force #000000');
    assert.ok(!unifiedCss.includes('#1e1f23 !important'), 'studio-unified.css must not force #1e1f23');
    assert.ok(smartCanvasCss.includes('var(--ds-bg, #0e0f12)'), 'smart-canvas.css must align dark bg to --ds-bg');
});

test('primary composer run button shows visible text label and drops excessive !important overrides', () => {
    const unifiedCss = fs.readFileSync(path.join(STATIC_DIR, 'css/studio-unified.css'), 'utf8');
    const runLabelBlock = unifiedCss.match(/\.composer-card\s+\.run-btn:not\(\.cascade-run-btn\)\s+\.run-btn-label\s*\{[\s\S]*?\}/);
    assert.ok(runLabelBlock, 'run-btn-label rule must exist');
    assert.ok(!runLabelBlock[0].includes('display: none'), 'run-btn-label must stay visible');
    const importantCount = (unifiedCss.match(/!important/g) || []).length;
    assert.ok(importantCount < 540, `Expected reduced !important count, got ${importantCount}`);
});

test('canvas-list removes Tailwind CDN, strips redundant Canvas badge, and wraps card titles cleanly', () => {
    const canvasListHtml = fs.readFileSync(path.join(STATIC_DIR, 'canvas-list.html'), 'utf8');
    const canvasListJs = fs.readFileSync(path.join(STATIC_DIR, 'js/canvas-list.js'), 'utf8');
    const canvasListCss = fs.readFileSync(path.join(STATIC_DIR, 'css/canvas-list.css'), 'utf8');
    assert.ok(!canvasListHtml.includes('tailwindcss-cdn.js'), 'canvas-list.html should not load Tailwind CDN');
    assert.ok(!canvasListJs.includes('ws-list-tag'), 'canvas-list.js should not render redundant list tag');
    assert.ok(!canvasListJs.includes("L('画布', 'Canvas')"), 'canvas-list.js should not render redundant 画布 badge');
    assert.ok(canvasListCss.includes('-webkit-line-clamp: 2'), 'canvas-list.css should allow 2-line titles');
    assert.ok(canvasListCss.includes('.w-3\\.5'), 'canvas-list.css should provide local icon size utilities');
});

test('index sidebar uses semantic <button class="nav-item"> and canvas controls have accessible labels', () => {
    const indexHtml = fs.readFileSync(path.join(STATIC_DIR, 'index.html'), 'utf8');
    const divNavItems = indexHtml.match(/<div class="nav-item/g) || [];
    const btnNavItems = indexHtml.match(/<button class="nav-item/g) || [];
    assert.equal(divNavItems.length, 0, 'index.html nav-item should not be clickable <div>');
    assert.equal(btnNavItems.length, 5, 'index.html should render 5 <button class="nav-item"> items');

    const smartCanvasHtml = fs.readFileSync(path.join(STATIC_DIR, 'smart-canvas.html'), 'utf8');
    assert.ok(smartCanvasHtml.includes('class="smart-left-dock-label"'), 'left dock should include visible labels');

    const agentJs = fs.readFileSync(path.join(STATIC_DIR, 'js/smart-canvas-agent.js'), 'utf8');
    assert.ok(agentJs.includes('id="saOrbBtn"') && agentJs.includes('sa-orb-label'), 'agent orb should expose visible label');
});

test('defaultSmartApiResolution unifies default 2k across models and MiniMax workbench is localized in Chinese', () => {
    const smartCanvasJs = fs.readFileSync(path.join(STATIC_DIR, 'js/smart-canvas.js'), 'utf8');
    const wsStart = smartCanvasJs.indexOf('function smartWorkspaceDefaultResolution(');
    const wsEnd = smartCanvasJs.indexOf('let settings = {', wsStart);
    const defStart = smartCanvasJs.indexOf('function defaultSmartApiResolution(');
    const defEnd = smartCanvasJs.indexOf('function smartApiResolutionOptions(', defStart);
    const ctx = vm.createContext({ window: {}, localStorage: { getItem: () => null, setItem: () => {} } });
    vm.runInContext(smartCanvasJs.slice(wsStart, wsEnd), ctx);
    vm.runInContext(smartCanvasJs.slice(defStart, defEnd), ctx);
    assert.equal(ctx.defaultSmartApiResolution('gpt-image-2'), '2k');
    assert.equal(ctx.defaultSmartApiResolution('seedream-v5-pro'), '2k');

    assert.ok(smartCanvasJs.includes('生成片段'));
    assert.ok(smartCanvasJs.includes('片段参数'));
    assert.ok(!smartCanvasJs.includes('>Generate clip<'));
    assert.ok(!smartCanvasJs.includes('>Clip settings<'));
});
