const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const smartCanvasSrc = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas.js'), 'utf8');
const smartCanvasHtml = fs.readFileSync(path.join(__dirname, '../static/smart-canvas.html'), 'utf8');
const smartCanvasCss = fs.readFileSync(path.join(__dirname, '../static/css/smart-canvas.css'), 'utf8');
const unifiedCss = fs.readFileSync(path.join(__dirname, '../static/css/studio-unified.css'), 'utf8');

function extractBlock(startMarker, endMarker){
    const start = smartCanvasSrc.indexOf(startMarker);
    assert.notEqual(start, -1, 'Missing marker: ' + startMarker);
    const end = smartCanvasSrc.indexOf(endMarker, start);
    assert.notEqual(end, -1, 'Missing end marker: ' + endMarker);
    return smartCanvasSrc.slice(start, end);
}

function createHarness(overrides = {}){
    const ctx = vm.createContext({
        isSmartGroupNode: n => Boolean(n && n.type === 'smart-group'),
        smartGroupMembers: n => Array.isArray(n?._members) ? n._members : [],
        smartPendingTasks: n => Array.isArray(n?.pendingTasks) ? n.pendingTasks : [],
        imageForDisplay: img => img,
        mediaKindForItem: img => {
            const k = img?.kind || img?.mediaKind;
            if(k) return k;
            const u = String(img?.url || '').toLowerCase();
            if(/\.(mp4|webm|mov)(\?|$)/.test(u)) return 'video';
            if(/\.(mp3|wav|m4a|aac)(\?|$)/.test(u)) return 'audio';
            if(/\.(txt|md|pdf|json)(\?|$)/.test(u)) return 'file';
            return 'image';
        },
        isTextMediaItem: img => /\.txt$/i.test(String(img?.url || '')),
        promptNodePromptItems: n => String(n?.text || '').split(n?.promptSeparator || ';').map(s => s.trim()).filter(Boolean),
        smartLoopCount: n => Math.max(1, Number(n?.count || 1)),
        smartSemanticNodeTitle: n => n?.title || '节点',
        jimengImageProviderId: () => '',
        smartCascadeIsLoopRunning: () => false,
        isApiLikeEngine: engine => ['api', 'volcengine'].includes(engine),
        tr: k => k === 'smart.promptPlaceholder' ? '描述你想生成或编辑的图片...' : k,
        escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        escapeAttr: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        settings: { engine: 'api', apiKind: 'image' },
        ...overrides,
    });

    const cardChunk = extractBlock('const SMART_GROUP_COLOR_PRESETS =', 'function closeSmartToolbarPopovers(');
    const ctxChunk = extractBlock('function composerContextMeta(', 'function updateComposer(');
    vm.runInContext(cardChunk + '\n' + ctxChunk, ctx);
    return ctx;
}

test('single image card renders LibTV outer header and grouped image toolbar with more popover', () => {
    const ctx = createHarness();
    const node = {
        id: 'n-img-1',
        type: 'smart-image',
        title: '角色设定图',
        starred: true,
        images: [{ url: '/output/hero.png', natural_w: 1696, natural_h: 2528 }],
    };

    const meta = ctx.smartCardVisualMeta(node);
    assert.equal(meta.cardKind, 'image');
    assert.equal(meta.icon, 'image');
    assert.equal(meta.metaText, '1696 × 2528');
    assert.equal(meta.toneClass, 'tone-image');

    const outerHtml = ctx.smartNodeOuterBarHtml(node, '角色设定图');
    assert.match(outerHtml, /class="node-outer-bar tone-image"/);
    assert.match(outerHtml, /data-rename-node="n-img-1"/);
    assert.match(outerHtml, /data-lucide="image"/);
    assert.match(outerHtml, /1696 × 2528/);

    const tbHtml = ctx.smartCardFloatingToolbarHtml(node);
    assert.match(tbHtml, /data-toolbar-kind="image"/);
    ['转视频', '裁剪', '扩图', '遮罩', '画笔', '宫格切分'].forEach(label => {
        assert.ok(tbHtml.includes(label), `Missing image toolbar action: ${label}`);
    });
    assert.match(tbHtml, /smart-toolbar-sep/);
    assert.match(tbHtml, /data-toolbar-popover-toggle="more"/);
    assert.match(tbHtml, /存入资产库/);
    assert.match(tbHtml, /生成下游图片/);
    assert.match(tbHtml, /生成下游视频/);
    assert.match(tbHtml, /sa-node-star-btn active/);
});

test('multi-image group card shows image-group count and join/zip actions', () => {
    const ctx = createHarness();
    const node = {
        id: 'n-imgs',
        type: 'smart-image',
        title: '分镜四图',
        images: [
            { url: '/output/a.png', natural_w: 1024, natural_h: 1024 },
            { url: '/output/b.png', natural_w: 1024, natural_h: 1024 },
        ],
    };

    const meta = ctx.smartCardVisualMeta(node);
    assert.equal(meta.cardKind, 'image-group');
    assert.equal(meta.icon, 'images');
    assert.equal(meta.metaText, '2 张');

    const tbHtml = ctx.smartCardFloatingToolbarHtml(node);
    assert.match(tbHtml, /data-toolbar-kind="image-group"/);
    ['预览', '宫格拼接', '拆出选中', '打包下载'].forEach(label => {
        assert.ok(tbHtml.includes(label), `Missing multi-image action: ${label}`);
    });
    assert.ok(!tbHtml.includes('>扩图<'), 'Multi-image toolbar should not display crop/outpaint');
});

test('video and audio cards render media-specific toolbars without disabled image editing buttons', () => {
    const ctx = createHarness();
    const videoNode = {
        id: 'n-vid',
        type: 'smart-image',
        title: '镜头视频',
        images: [{ url: '/output/clip.mp4', kind: 'video', natural_w: 1280, natural_h: 720 }],
    };
    const vMeta = ctx.smartCardVisualMeta(videoNode);
    assert.equal(vMeta.cardKind, 'video');
    assert.equal(vMeta.icon, 'film');
    assert.equal(vMeta.metaText, '1280 × 720');
    const vTb = ctx.smartCardFloatingToolbarHtml(videoNode);
    assert.match(vTb, /data-toolbar-kind="video"/);
    assert.ok(vTb.includes('播放预览'));
    assert.ok(vTb.includes('续写 / 参考视频'));
    ['裁剪', '扩图', '遮罩', '画笔', '宫格切分'].forEach(forbidden => {
        assert.ok(!vTb.includes(forbidden), `Video toolbar must not include ${forbidden}`);
    });

    const audioNode = {
        id: 'n-aud',
        type: 'smart-image',
        title: '旁白',
        images: [{ url: '/output/voice.mp3', kind: 'audio' }],
    };
    const aMeta = ctx.smartCardVisualMeta(audioNode);
    assert.equal(aMeta.cardKind, 'audio');
    assert.equal(aMeta.icon, 'volume-2');
    assert.equal(aMeta.metaText, 'AUDIO');
    const aTb = ctx.smartCardFloatingToolbarHtml(audioNode);
    assert.match(aTb, /data-toolbar-kind="audio"/);
    assert.ok(aTb.includes('用于视频配音'));
    assert.ok(!aTb.includes('裁剪'));
});

test('empty, prompt, smart-group, and loop cards render distinct headers, popovers, and primary CTAs', () => {
    const ctx = createHarness();

    const emptyNode = { id: 'n-empty', type: 'smart-image', images: [] };
    const eTb = ctx.smartCardFloatingToolbarHtml(emptyNode);
    assert.match(eTb, /data-toolbar-kind="empty"/);
    ['上传媒体', '资产库', '文生图', '文生视频'].forEach(label => {
        assert.ok(eTb.includes(label), `Empty toolbar missing ${label}`);
    });

    const promptNode = {
        id: 'n-prompt',
        type: 'smart-prompt',
        title: '角色描述',
        text: '女孩特写; 背影远景',
        llmEnabled: true,
        promptSplitEnabled: true,
        promptSeparator: ';',
    };
    const pMeta = ctx.smartCardVisualMeta(promptNode);
    assert.equal(pMeta.cardKind, 'prompt');
    assert.equal(pMeta.icon, 'sparkles');
    assert.equal(pMeta.metaText, 'LLM · 2 段');
    const pTb = ctx.smartCardFloatingToolbarHtml(promptNode);
    assert.match(pTb, /data-toolbar-kind="prompt"/);
    assert.match(pTb, /data-toolbar-popover-toggle="prompt-create"/);
    ['继续创作', '连接生成图片', '连接生成视频', '接入循环控制', '模板库', '拆分', '存为提示词预设', '复制文本'].forEach(label => {
        assert.ok(pTb.includes(label), `Prompt toolbar missing ${label}`);
    });
    assert.match(pTb, /data-smart-card-action="prompt-run-llm"/);

    const groupNode = {
        id: 'n-group',
        type: 'smart-group',
        title: '产品组',
        groupColor: 'violet',
        images: [{ url: '/output/1.png' }, { url: '/output/2.png' }],
    };
    const gOuter = ctx.smartNodeOuterBarHtml(groupNode, '产品组');
    assert.match(gOuter, /node-group-color-dot/);
    const gTb = ctx.smartCardFloatingToolbarHtml(groupNode);
    assert.match(gTb, /data-toolbar-kind="group"/);
    assert.match(gTb, /data-toolbar-popover-toggle="group-color"/);
    assert.match(gTb, /data-group-color-pick="emerald"/);
    assert.match(gTb, /data-smart-card-action="run-group"/);
    assert.ok(gTb.includes('整理排列') && gTb.includes('宫格拼接') && gTb.includes('整组生成'));

    const loopNode = {
        id: 'n-loop',
        type: 'smart-loop',
        title: '批量循环',
        count: 3,
        mode: 'parallel',
        imageInput: true,
        showPrompt: true,
    };
    const lMeta = ctx.smartCardVisualMeta(loopNode);
    assert.equal(lMeta.cardKind, 'loop');
    assert.equal(lMeta.metaText, '3 轮 · 并行');
    const lTb = ctx.smartCardFloatingToolbarHtml(loopNode);
    assert.match(lTb, /data-toolbar-kind="loop"/);
    assert.ok(lTb.includes('并行') && lTb.includes('图批') && lTb.includes('词变量') && lTb.includes('接下游') && lTb.includes('运行 3 轮'));
});

test('composerContextMeta adapts label and placeholder by selected card type and media kind', () => {
    const ctx = createHarness();

    const emptyImg = ctx.composerContextMeta({ id: '1', type: 'smart-image', images: [] }, { engine: 'api', apiKind: 'image' });
    assert.equal(emptyImg.label, '文生图');
    assert.equal(emptyImg.kind, 'image');

    const emptyVid = ctx.composerContextMeta({ id: '1', type: 'smart-image', images: [] }, { engine: 'api', apiKind: 'video' });
    assert.equal(emptyVid.label, '文生视频');
    assert.equal(emptyVid.kind, 'video');

    const editImg = ctx.composerContextMeta({ id: '2', type: 'smart-image', images: [{ url: '/a.png' }] }, { engine: 'api', apiKind: 'image' });
    assert.equal(editImg.label, '参考改图');

    const img2vid = ctx.composerContextMeta({ id: '2', type: 'smart-image', images: [{ url: '/a.png' }] }, { engine: 'api', apiKind: 'video' });
    assert.equal(img2vid.label, '图生视频');

    const multiImg = ctx.composerContextMeta({ id: '3', type: 'smart-image', images: [{ url: '/a.png' }, { url: '/b.png' }] }, { engine: 'api', apiKind: 'image' });
    assert.equal(multiImg.label, '多图融合 · 2 张');

    const vidRef = ctx.composerContextMeta({ id: '4', type: 'smart-image', images: [{ url: '/v.mp4', kind: 'video' }] }, { engine: 'api', apiKind: 'video' });
    assert.equal(vidRef.label, '视频续写参考');

    const grp = ctx.composerContextMeta({ id: '5', type: 'smart-group', images: [] }, { engine: 'api', apiKind: 'image' });
    assert.equal(grp.label, '分组协同生图');
});

test('HTML and CSS coordinate LibTV card headers, toolbar CTAs, and cache versions cleanly', () => {
    assert.ok(smartCanvasHtml.includes('id="composerContextBadge"'), 'smart-canvas.html must include composerContextBadge');
    assert.match(smartCanvasHtml, /smart-canvas\.css\?v=[0-9.]+/);
    assert.match(smartCanvasHtml, /studio-unified\.css\?v=[0-9.]+/);
    assert.match(smartCanvasHtml, /smart-canvas\.js\?v=[0-9.]+/);

    assert.ok(smartCanvasCss.includes('.node-outer-bar'), 'smart-canvas.css must style .node-outer-bar');
    assert.ok(smartCanvasCss.includes('.smart-toolbar-popover'), 'smart-canvas.css must style .smart-toolbar-popover');
    assert.ok(smartCanvasCss.includes('.smart-group-node[data-group-color="blue"]'), 'smart-canvas.css must style group color accents');

    assert.ok(unifiedCss.includes('button.smart-tb-btn.is-primary'), 'studio-unified.css must preserve primary CTA toolbar button');
    assert.ok(!/\.smart-node-floating-menu button\s*\{/.test(unifiedCss), 'studio-unified.css must not unconditionally override popover/color buttons inside floating menu');
});
