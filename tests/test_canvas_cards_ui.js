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
    const eMeta = ctx.smartCardVisualMeta(emptyNode);
    assert.equal(eMeta.cardKind, 'empty');
    assert.equal(eMeta.icon, 'image');
    assert.equal(eMeta.typeLabel, '图片节点');
    assert.equal(eMeta.metaText, '待生成');
    const eTb = ctx.smartCardFloatingToolbarHtml(emptyNode);
    assert.match(eTb, /data-toolbar-kind="empty"/);
    ['生成图片', '生成视频', '上传媒体', '资产库'].forEach(label => {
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

test('HTML and CSS coordinate LibTV card headers, toolbar CTAs, engine dropdown, and cache versions cleanly', () => {
    assert.ok(!smartCanvasHtml.includes('id="composerContextBadge"'), 'smart-canvas.html must remove composerContextBadge');
    assert.ok(smartCanvasHtml.includes('id="engineDropdown"'), 'smart-canvas.html must include engineDropdown');
    assert.ok(smartCanvasHtml.includes('id="engineSelectBtn"'), 'smart-canvas.html must include engineSelectBtn');
    assert.ok(smartCanvasHtml.includes('id="engineSelectMenu"'), 'smart-canvas.html must include engineSelectMenu');
    assert.ok(smartCanvasHtml.includes('id="engineSelect"'), 'smart-canvas.html must keep engineSelect for state compatibility');
    assert.ok(smartCanvasHtml.includes('data-create-type="upload"'), 'createMenu must include direct upload option');
    assert.ok(smartCanvasHtml.includes('data-create-type="image"'), 'createMenu must include empty image generation option');
    assert.match(smartCanvasHtml, /smart-canvas\.css\?v=[0-9.]+/);
    assert.match(smartCanvasHtml, /studio-unified\.css\?v=[0-9.]+/);
    assert.match(smartCanvasHtml, /smart-canvas\.js\?v=[0-9.]+/);

    assert.ok(smartCanvasCss.includes('.node-outer-bar'), 'smart-canvas.css must style .node-outer-bar');
    assert.ok(smartCanvasCss.includes('.smart-toolbar-popover'), 'smart-canvas.css must style .smart-toolbar-popover');
    assert.ok(smartCanvasCss.includes('.smart-group-node[data-group-color="blue"]'), 'smart-canvas.css must style group color accents');
    assert.ok(smartCanvasCss.includes('.size-ratio-grid'), 'smart-canvas.css must style .size-ratio-grid');
    assert.ok(smartCanvasCss.includes('.image-corner-actions'), 'smart-canvas.css must style .image-corner-actions');
    assert.ok(smartCanvasCss.includes('.engine-select-popover'), 'smart-canvas.css must style .engine-select-popover');

    assert.ok(unifiedCss.includes('button.smart-tb-btn.is-primary'), 'studio-unified.css must preserve primary CTA toolbar button');
    assert.ok(unifiedCss.includes('.engine-select-btn'), 'studio-unified.css must style .engine-select-btn');
    assert.ok(unifiedCss.includes('.size-ratio-card.active'), 'studio-unified.css must style active .size-ratio-card');
    assert.ok(!/\.smart-node-floating-menu button\s*\{/.test(unifiedCss), 'studio-unified.css must not unconditionally override popover/color buttons inside floating menu');
});

test('renderSizePickerControl renders LibTV resolution grid, pixel badge, and 5-col ratio icons per model', () => {
    const ctx = vm.createContext({
        tr: k => k,
        escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        escapeAttr: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        isSoonStudioProviderId: pid => String(pid || '').toLowerCase() === 'soonstudio',
        isGptImageAutoSizeModel: m => /gpt-?image-?2/i.test(String(m || '')),
        defaultSmartApiResolution: m => /gpt-?image-?2/i.test(String(m || '')) ? '4k' : '1k',
        activeComposerNode: () => null,
        selectedNode: () => null,
        selectedImage: { nodeId: '', index: -1 },
        imagesForNode: () => [],
        isAudioMediaItem: () => false,
        apiImageSize: (ratio, res) => {
            const table = { 'square:1k': '1024x1024', 'square:1.5k': '1536x1536', 'square:2k': '2048x2048', 'square:8k': '8192x8192', 'wide:2k': '2560x1440' };
            return table[`${ratio}:${res}`] || '2048x2048';
        },
        settings: { engine: 'api', apiKind: 'image', provider_id: 'soonstudio', model: 'Dola-Seedream-5.0-Flash', ratio: 'square', resolution: '2k' },
    });
    const resOptsChunk = extractBlock('function smartApiResolutionOptions(', 'function supportsExtendedQuality(');
    const sizeChunk = extractBlock('function ratioLabel(', 'function renderInlineCustomRatioFields(');
    vm.runInContext(resOptsChunk + '\n' + sizeChunk, ctx);

    const dolaHtml = ctx.renderSizePickerControl('', true);
    assert.match(dolaHtml, /class="size-res-grid"[^>]*repeat\(3,/);
    ['1K', '1.5K', '2K'].forEach(r => assert.ok(dolaHtml.includes(`>${r}<`), `Missing ${r}`));
    assert.ok(!dolaHtml.includes('data-size-scope="auto"'), 'Non-auto model should hide Auto scope button');
    assert.ok(dolaHtml.includes('size-pixel-badge') && dolaHtml.includes('2048 × 2048'), 'Missing pixel badge');
    assert.match(dolaHtml, /class="size-ratio-grid"/);
    assert.match(dolaHtml, /class="size-ratio-icon ratio-icon r-wide"/);
    assert.match(dolaHtml, /class="size-ratio-icon ratio-icon r-ultrawide"/);

    ctx.settings.model = 'gemini-nano-banana-3';
    ctx.settings.resolution = '8k';
    const nb3Html = ctx.renderSizePickerControl('', true);
    assert.match(nb3Html, /class="size-res-grid"[^>]*repeat\(4,/);
    ['1K', '2K', '4K', '8K'].forEach(r => assert.ok(nb3Html.includes(`>${r}<`), `Missing NB3 ${r}`));

    ctx.settings.model = 'gpt-image-2.6';
    const gptHtml = ctx.renderSizePickerControl('', true);
    assert.ok(gptHtml.includes('data-size-scope="auto"'), 'GPT Image model should include Auto scope button');
});

test('empty generate placeholder removes click-upload text and corner replace tracks history versions', () => {
    const emptyNode = { id: 'n-gen-1', type: 'smart-image', title: '图片节点', images: [] };
    const imgNode = {
        id: 'n-rep-1',
        type: 'smart-image',
        title: 'old.png',
        w: 240,
        h: 240,
        images: [{ url: '/output/old.png', name: 'old.png', kind: 'image', natural_w: 800, natural_h: 800 }],
    };
    const nodes = [emptyNode, imgNode];
    const connections = [{ from: 'p-1', to: 'n-rep-1' }];
    let rendered = 0;
    let saved = 0;
    const ctx = vm.createContext({
        nodes,
        connections,
        selectedId: '',
        selectedIds: [],
        selectedImage: { nodeId: '', index: -1 },
        tr: k => k,
        escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        escapeAttr: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        smartCardResolutionText: img => (img?.natural_w && img?.natural_h ? `${img.natural_w} × ${img.natural_h}` : ''),
        mediaKindForItem: item => item?.kind || 'image',
        isVideoMediaItem: item => item?.kind === 'video',
        isAudioMediaItem: item => item?.kind === 'audio',
        smartPreviewImgHtml: (img, _, attrs) => `<img src="${img.url}" ${attrs}>`,
        imageForDisplay: img => img,
        smartPendingTasks: () => [],
        smartRecoverableImageTask: () => null,
        smartMinimaxBodyHtml: () => '',
        smartGroupBodyHtml: () => '',
        promptNodeBodyHtml: () => '',
        smartLoopBodyHtml: () => '',
        smartPendingStatusStripHtml: () => '',
        singleMediaHtml: img => `<img src="${img.url}">`,
        historyGroupForNode: () => null,
        uploadTitleForItems: imgs => imgs[0]?.name || 'Image',
        pushUndo: () => {},
        render: () => { rendered++; },
        updateComposer: () => {},
        scheduleSave: () => { saved++; },
        toast: () => {},
    });
    const chunk = extractBlock('function smartNodeHistoryVersions(', 'function jimengPendingBodyHtml(');
    vm.runInContext(chunk, ctx);

    const emptyBody = ctx.nodeBodyHtml(emptyNode, { width: 280, height: 180 });
    assert.ok(emptyBody.includes('is-generate-placeholder'), 'Empty node should render generate placeholder');
    assert.ok(!emptyBody.includes('data-upload-action="files"'), 'Empty node must not bind direct click upload attribute');
    assert.ok(!emptyBody.includes('点击上传'), 'Empty node must not prompt click upload');

    const imgBodyBefore = ctx.nodeBodyHtml(imgNode, { width: 240, height: 240 });
    assert.match(imgBodyBefore, /image-replace-btn/);
    assert.match(imgBodyBefore, /image-history-btn is-empty/);
    assert.match(imgBodyBefore, /image-clear-btn/);
    assert.match(imgBodyBefore, /data-image-clear="0"/);
    assert.ok(!ctx.smartMediaCornerActionsHtml(imgNode, 0, true).includes('image-clear-btn'), 'Compact grid cell must not duplicate delete icon');

    const ok = ctx.replaceSmartNodeImageAt('n-rep-1', 0, {
        url: '/output/new.png',
        name: 'new.png',
        kind: 'image',
        natural_w: 1600,
        natural_h: 900,
    });
    assert.equal(ok, true);
    assert.equal(imgNode.id, 'n-rep-1');
    assert.deepEqual(connections, [{ from: 'p-1', to: 'n-rep-1' }]);
    assert.equal(imgNode.images[0].url, '/output/new.png');
    assert.equal(imgNode.replaceHistory.length, 1);
    assert.equal(imgNode.replaceHistory[0].url, '/output/old.png');
    assert.equal(rendered, 1);
    assert.equal(saved, 1);

    const actionsAfter = ctx.smartMediaCornerActionsHtml(imgNode, 0, false);
    assert.match(actionsAfter, /image-history-btn has-history/);
    assert.match(actionsAfter, /data-history-restore-idx="0"/);
    assert.ok(actionsAfter.includes('old.png'));

    // Clearing current image keeps node, connections, prompt, and runSettings intact for instant regeneration
    imgNode.runPrompt = '保持产品主体生成对比图';
    imgNode.runSettings = { model: 'seedream-v5-pro', ratio: '1:1', resolution: '2k' };
    imgNode.runStartedAt = 12345;
    imgNode.runFinishedAt = 67890;
    imgNode.runElapsedMs = 55545;
    imgNode.outputKind = 'image';
    imgNode.w = 360;
    imgNode.h = 360;
    const cleared = ctx.clearSmartNodeImageAt('n-rep-1', 0);
    assert.equal(cleared, true);
    assert.equal(imgNode.images.length, 0);
    assert.equal(imgNode.runPrompt, '保持产品主体生成对比图');
    assert.deepEqual(imgNode.runSettings, { model: 'seedream-v5-pro', ratio: '1:1', resolution: '2k' });
    assert.deepEqual(connections, [{ from: 'p-1', to: 'n-rep-1' }]);
    assert.equal(imgNode.replaceHistory[0].url, '/output/new.png');
    assert.equal(imgNode.runStartedAt, undefined);
    assert.equal(imgNode.runFinishedAt, undefined);
    assert.equal(imgNode.w, undefined);
    assert.equal(imgNode.h, undefined);
    assert.equal(imgNode.title, '图片节点');
    assert.equal(ctx.selectedId, 'n-rep-1');
    const bodyAfterClear = ctx.nodeBodyHtml(imgNode, { width: 280, height: 180 });
    assert.ok(bodyAfterClear.includes('is-generate-placeholder'));
});

test('cards expose resize handle when selected or hovered, respect natural aspect ratio, and maintain readable min width', () => {
    assert.ok(smartCanvasSrc.includes('<div class="node-resize-handle"'), 'smart-canvas.js should render resize handle elements');
    assert.ok(!/\.node-resize-handle\s*\{\s*display:none !important/.test(smartCanvasCss), 'smart-canvas.css must not hide .node-resize-handle with display:none !important');
    assert.ok(!/\.node-resize-handle[\s\S]{0,160}display:\s*none !important/.test(unifiedCss), 'studio-unified.css must not hide .node-resize-handle with display:none !important');
    assert.match(smartCanvasCss, /\.image-node\.selected \.node-resize-handle[\s\S]*opacity:\s*\.92/);

    const ctx = vm.createContext({
        isAudioMediaItem: img => img?.kind === 'audio',
        isFileMediaItem: img => img?.kind === 'file',
        isTextMediaItem: img => img?.kind === 'text',
    });
    const constsChunk = extractBlock('const MEDIA_NODE_DEFAULT_SCALE =', 'function createImageNodeAt(');
    const layoutChunk = extractBlock('function mediaLayoutSize(', 'function groupImageGridLayout(');
    vm.runInContext(constsChunk + '\n' + layoutChunk, ctx);

    const cases = [
        { name: '1:1', natural_w: 2048, natural_h: 2048, w: 120, h: 480 },
        { name: '3:4', natural_w: 1840, natural_h: 2464, w: 140, h: 140 },
        { name: '9:16', natural_w: 1080, natural_h: 1920, w: 90, h: 600 },
        { name: '9:21', natural_w: 900, natural_h: 2100 },
        { name: '16:9', natural_w: 1920, natural_h: 1080, w: 800, h: 120 },
        { name: '21:9', natural_w: 2520, natural_h: 1080 },
    ];
    cases.forEach(c => {
        const res = ctx.singleImageLayout({ natural_w: c.natural_w, natural_h: c.natural_h }, { type: 'smart-image', w: c.w, h: c.h }, 2);
        assert.ok(res.width >= 300 && res.width <= 520, `${c.name} width out of bounds: ${res.width}`);
        const expectedRatio = c.natural_w / c.natural_h;
        const actualRatio = res.width / res.height;
        assert.ok(Math.abs(actualRatio - expectedRatio) < 0.02, `${c.name} ratio mismatch: got ${actualRatio} vs ${expectedRatio}`);
    });

    const audioRes = ctx.singleImageLayout({ kind: 'audio' }, { type: 'smart-image', w: 120, h: 90 }, 2);
    assert.ok(audioRes.width >= 300, `Audio width too narrow: ${audioRes.width}`);
});

test('multi-image cards and pending placeholders match single-image 440px per-item size and normalize legacy scales', () => {
    const ctx = vm.createContext({
        isAudioMediaItem: img => img?.kind === 'audio',
        isFileMediaItem: img => img?.kind === 'file',
        isTextMediaItem: img => img?.kind === 'text',
        pendingBaseBoxSize: () => ({ w: 440, h: 440 }),
    });
    const scaleChunk = extractBlock('function nodeScale(', 'function createImageNodeAt(');
    const singleChunk = extractBlock('function mediaLayoutSize(', 'function groupImageGridLayout(');
    const layoutChunk = extractBlock('function imageLayout(', 'function smartLoopCount(');
    const pendingChunk = extractBlock('function pendingBoxSize(', 'function mentionTokenHtml(');
    vm.runInContext(scaleChunk + '\n' + singleChunk + '\n' + layoutChunk + '\n' + pendingChunk, ctx);

    assert.equal(vm.runInContext('MEDIA_GROUP_DEFAULT_SCALE', ctx), 2);
    assert.equal(vm.runInContext('MEDIA_GROUP_THUMB_BASE', ctx), 220);

    const twoImgs = [
        { url: '/a.png', natural_w: 2048, natural_h: 2048 },
        { url: '/b.png', natural_w: 2048, natural_h: 2048 },
    ];
    const singleLayout = ctx.imageLayout([twoImgs[0]], 2, { type: 'smart-image', images: [twoImgs[0]], scale: 2 });
    assert.equal(singleLayout.width, 440);
    assert.equal(singleLayout.height, 440);

    // Unset scale and legacy default scales (0.8, 1, 1.6) without userScaled normalize to scale=2 -> 440px/item
    for (const legacyScale of [undefined, 0.8, 1, 1.6]) {
        const node = { type: 'smart-image', images: twoImgs, w: 600, h: 348 };
        if (legacyScale !== undefined) node.scale = legacyScale;
        const resolvedScale = ctx.mediaNodeDefaultScale(node);
        assert.equal(resolvedScale, 2, `legacy scale ${legacyScale} should normalize to 2`);
        assert.equal(ctx.nodeScale(node), 2, `nodeScale for legacy scale ${legacyScale} should normalize to 2`);
        const multi = ctx.imageLayout(twoImgs, resolvedScale, node);
        assert.equal(multi.thumb, 440, `thumb size for legacy scale ${legacyScale} must match single-image 440px`);
        assert.equal(multi.cols, 2);
        assert.equal(multi.rows, 1);
        assert.equal(multi.width, 928);
        assert.equal(multi.height, 472);
    }

    // Explicitly user-resized multi-image node keeps its custom scale
    const customNode = { type: 'smart-image', images: twoImgs, scale: 1, userScaled: true };
    assert.equal(ctx.mediaNodeDefaultScale(customNode), 1);
    assert.equal(ctx.nodeScale(customNode), 1);
    const customLayout = ctx.imageLayout(twoImgs, 1, customNode);
    assert.equal(customLayout.thumb, 220);

    // Pending 2-image placeholder matches finished 2-image box dimensions (no jump on completion)
    assert.deepEqual({ ...ctx.pendingBoxSize(2, {}) }, { w: 928, h: 472 });
});
