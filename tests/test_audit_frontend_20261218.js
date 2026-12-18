const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const smartCanvasSrc = fs.readFileSync(path.join(ROOT, 'static/js/smart-canvas.js'), 'utf8');
const engineSrc = fs.readFileSync(path.join(ROOT, 'static/js/smart-canvas-engine.js'), 'utf8');

function extractBlock(src, startMarker, endMarker) {
    const start = src.indexOf(startMarker);
    assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
    const end = endMarker ? src.indexOf(endMarker, start) : -1;
    if (endMarker) assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
    return end >= 0 ? src.slice(start, end) : src.slice(start);
}

test('single-image video defaults to first-frame I2V, multi-media enables R2V, and unchecking frameRoles does not force multimodal', () => {
    const code = extractBlock(
        smartCanvasSrc,
        'function applyDefaultVideoModeForMediaCounts(',
        'function isApiLikeEngine('
    );
    let counts = { images: 1, videos: 0, audios: 0 };
    const ctx = vm.createContext({
        connectedVideoMediaCounts: () => counts,
        settings: {},
    });
    vm.runInContext(code, ctx);

    // 1 image -> first_frame I2V
    const s1 = { videoMultimodal: false, videoUseFrameRoles: false, _videoMultimodalUserSet: false, _videoFrameRolesUserSet: false };
    ctx.applyDefaultVideoModeForMediaCounts(s1, { images: 1, videos: 0, audios: 0 });
    assert.equal(s1.videoUseFrameRoles, true);
    assert.equal(s1.videoMultimodal, false);

    // >= 2 images (or video/audio) -> R2V
    const s2 = { videoMultimodal: false, videoUseFrameRoles: false, _videoMultimodalUserSet: false, _videoFrameRolesUserSet: false };
    ctx.applyDefaultVideoModeForMediaCounts(s2, { images: 2, videos: 0, audios: 0 });
    assert.equal(s2.videoMultimodal, true);

    const sVid = { videoMultimodal: false, videoUseFrameRoles: false, _videoMultimodalUserSet: false, _videoFrameRolesUserSet: false };
    ctx.applyDefaultVideoModeForMediaCounts(sVid, { images: 1, videos: 1, audios: 0 });
    assert.equal(sVid.videoMultimodal, true);

    // Unchecking videoUseFrameRoles passes preferMultimodal=false and must NOT force videoMultimodal=true
    const sUncheck = { videoMultimodal: false, videoUseFrameRoles: false, _videoMultimodalUserSet: false, _videoFrameRolesUserSet: true };
    ctx.normalizeSmartVideoModeSettings(sUncheck, false, { images: 1, videos: 0, audios: 0 });
    assert.equal(sUncheck.videoUseFrameRoles, false);
    assert.equal(sUncheck.videoMultimodal, false);
});

test('buildPromptRequest preserves role="mask" and numbers non-mask refs sequentially', () => {
    const start = smartCanvasSrc.indexOf('function buildPromptRequest(');
    const end = smartCanvasSrc.indexOf('function outgoingConnectionsFor(', start);
    const code = smartCanvasSrc.slice(start, end);
    const ctx = vm.createContext({
        smartLoopContext: null,
        collectPromptParts: () => [{ type: 'text', text: 'make jacket red' }],
        originalPromptTextFromParts: parts => parts.map(p => p.text || '').join(''),
        rhDefaultPromptSuggestion: () => '',
        isSmartImageNode: () => true,
        isSmartGroupNode: () => false,
        promptInput: { innerHTML: '', textContent: 'make jacket red' },
        selectedNode: () => null,
        activeComposerSubject: null,
        defaultReferenceImagesFor: () => [
            { url: '/output/base.png', name: 'base.png', kind: 'image', role: '' },
            { url: '/output/base_mask.png', name: 'base_mask.png', kind: 'image', role: 'mask' },
            { url: '/output/style.png', name: 'style.png', kind: 'image', role: 'image_9' },
        ],
        blockedInputRefKeys: () => new Set(),
        inputRefKey: r => r.url,
        uniqueReferenceImages: list => list,
        mediaKindForItem: () => 'image',
        textForNode: () => '',
        inputPromptTextFor: () => '',
        settings: { engine: 'api', apiKind: 'image' },
        SMART_REFERENCE_IMAGE_MAX: 8,
        tr: k => k,
    });
    vm.runInContext(code, ctx);
    const res = ctx.buildPromptRequest({ id: 'n1', type: 'smart-image', promptDraftText: 'make jacket red' }, null, false, null);
    assert.equal(res.refs.length, 3);
    assert.equal(res.refs[0].role, 'image_1');
    assert.equal(res.refs[1].role, 'mask');
    assert.equal(res.refs[2].role, 'image_2');
});

test('clampSmartSettingsForCurrentModel preserves 1.5k/3k/8k when supported, defaults to 2k, and clamps unsupported video capabilities', () => {
    const resStart = smartCanvasSrc.indexOf('function smartWorkspaceDefaultResolution(');
    const resEnd = smartCanvasSrc.indexOf('let settings = {', resStart);
    const clampBlock = extractBlock(smartCanvasSrc, 'function clampSmartSettingsForCurrentModel(', 'function isApiLikeEngine(');
    const helperBlock = extractBlock(smartCanvasSrc, 'function defaultSmartApiResolution(', 'function isGrsaiProviderId(');
    const durSpecBlock = extractBlock(smartCanvasSrc, 'function videoModelDurationSpec(', 'function videoModelResolutionOptions(');
    const resOptsBlock = extractBlock(smartCanvasSrc, 'function videoModelResolutionOptions(', 'function renderVideoAspectControl(');
    const videoCapBlock = extractBlock(smartCanvasSrc, 'const SOONSTUDIO_FAL_PREFIXES_UI =', 'function renderVideoUnsupportedMediaNotice(');

    const ctx = vm.createContext({
        localStorage: { getItem: () => null, setItem: () => {} },
        isApiLikeEngine: e => ['api', 'volcengine'].includes(String(e || '').toLowerCase()),
        isGptImageAutoSizeModel: m => /gpt-?image-?2/i.test(String(m || '')),
        isSoonStudioProviderId: pid => pid === 'soonstudio',
        normalizeSmartOutputFormatSettings: s => s,
        supportsExtendedQuality: () => false,
        connectedVideoMediaCounts: () => ({ images: 1, videos: 0, audios: 0 }),
        isJimengProviderId: () => false,
        videoProviderById: id => id === 'soonstudio' ? { id: 'soonstudio', base_url: 'https://api.soonstudio.ai' } : null,
        tr: k => k,
        settings: {},
    });
    vm.runInContext(resStart < resEnd ? smartCanvasSrc.slice(resStart, resEnd) : '', ctx);
    vm.runInContext(helperBlock, ctx);
    vm.runInContext(durSpecBlock, ctx);
    vm.runInContext(resOptsBlock, ctx);
    vm.runInContext(videoCapBlock, ctx);
    vm.runInContext(clampBlock, ctx);

    assert.equal(ctx.smartWorkspaceDefaultResolution(), '2k');

    // Preserve 8k for SoonStudio Nano Banana 3
    const s8k = { engine: 'api', apiKind: 'image', provider_id: 'soonstudio', model: 'gemini-nano-banana-3', resolution: '8k', quality: 'max' };
    ctx.clampSmartSettingsForCurrentModel(s8k);
    assert.equal(s8k.resolution, '8k');
    assert.equal(s8k.quality, 'high');

    // Preserve 1.5k and clamp out-of-enum 3k down to 2k for seedream-v5.5
    const s15k = { engine: 'api', apiKind: 'image', provider_id: 'soonstudio', model: 'seedream-v5.5', resolution: '1.5k' };
    ctx.clampSmartSettingsForCurrentModel(s15k);
    assert.equal(s15k.resolution, '1.5k');
    const s3k = { engine: 'api', apiKind: 'image', provider_id: 'soonstudio', model: 'seedream-v5.5', resolution: '3k' };
    ctx.clampSmartSettingsForCurrentModel(s3k);
    assert.equal(s3k.resolution, '2k');

    // Clamp unsupported 8k down to 2k default on standard model
    const sClamp = { engine: 'api', apiKind: 'image', provider_id: 'comfly', model: 'seedream-v5-pro', resolution: '8k' };
    ctx.clampSmartSettingsForCurrentModel(sClamp);
    assert.equal(sClamp.resolution, '2k');

    // Video clamp: higgsfield-v1 hides aspectRatio/resolution/generateAudio
    const sVid = {
        engine: 'api', apiKind: 'video', videoProvider: 'soonstudio', videoModel: 'higgsfield-v1',
        videoResolution: '1080p', videoAspect: '21:9', videoGenerateAudio: true, videoWatermark: true,
        videoEnhancePrompt: true, videoDuration: 5,
    };
    ctx.clampSmartSettingsForCurrentModel(sVid, { images: 1, videos: 0, audios: 0 });
    assert.equal(sVid.videoResolution, '');
    assert.equal(sVid.videoAspect, '');
    assert.equal(sVid.videoGenerateAudio, false);
    assert.equal(sVid.videoWatermark, false);
    assert.equal(sVid.videoEnhancePrompt, true);
});

test('IncrementalSyncTracker sends full logs on prepend and append_logs only on strict tail append', () => {
    const { IncrementalSyncTracker } = require(path.join(ROOT, 'static/js/smart-canvas-engine.js'));

    const tracker = new IncrementalSyncTracker();
    const base = {
        title: 'Test',
        icon: 'layers',
        viewport: { x: 0, y: 0, scale: 1 },
        settings: {},
        nodes: [{ id: 'n1', type: 'smart-image' }],
        connections: [],
        logs: [{ id: 'log-1', status: 'success' }],
    };
    tracker.setBaseline(base);

    // Prepend (newest first, as addSmartGenerationLog does) -> MUST send patch.logs, NOT append_logs
    const prepended = {
        ...base,
        logs: [{ id: 'log-2', status: 'success' }, { id: 'log-1', status: 'success' }],
    };
    const deltaPrep = tracker.computeDelta(prepended);
    assert.equal(deltaPrep.mode, 'patch');
    assert.ok(Array.isArray(deltaPrep.body.logs));
    assert.equal(deltaPrep.body.append_logs, undefined);
    assert.equal(deltaPrep.body.node_order, undefined);

    // Strict tail append -> sends append_logs
    tracker.setBaseline(base, deltaPrep.snapshot);
    tracker.setBaseline(base);
    const appended = {
        ...base,
        logs: [{ id: 'log-1', status: 'success' }, { id: 'log-2', status: 'success' }],
    };
    const deltaApp = tracker.computeDelta(appended);
    assert.equal(deltaApp.mode, 'patch');
    assert.deepEqual(deltaApp.body.append_logs, [{ id: 'log-2', status: 'success' }]);
    assert.equal(deltaApp.body.logs, undefined);
});

test('pickCompanionImageModel and selectedAbComparePair pick sibling comparison models and 2-image pairs cleanly', () => {
    const pickBlock = extractBlock(smartCanvasSrc, 'function pickCompanionImageModel(', 'function switchModelBranchAndRun(');
    const pairBlock = extractBlock(smartCanvasSrc, 'function selectedAbComparePair(', 'let abCompareSwapped = false;');
    const providers = [
        { id: 'comfly', enabled: true, image_models: ['nano-banana-2.1', 'seedream-v5-pro', 'gpt-image-2.6'] },
    ];
    let currentSelection = ['img-a', 'img-b'];
    const ctx = vm.createContext({
        apiImageProviders: () => providers,
        apiProviders: providers,
        providerImageModels: id => (providers.find(p => p.id === id)?.image_models || []),
        selectedNodeIds: () => currentSelection,
        nodes: [
            { id: 'img-a', images: [{ url: '/output/a.png', kind: 'image' }] },
            { id: 'img-b', images: [{ url: '/output/b.png', kind: 'image' }] },
            { id: 'vid-c', images: [{ url: '/output/c.mp4', kind: 'video' }] },
        ],
        imageForDisplay: x => x,
        mediaKindForItem: x => x?.kind || 'image',
    });
    vm.runInContext(pickBlock, ctx);
    vm.runInContext(pairBlock, ctx);

    const comp1 = ctx.pickCompanionImageModel('comfly', 'nano-banana-2.1');
    assert.equal(comp1.model, 'seedream-v5-pro');
    const comp2 = ctx.pickCompanionImageModel('comfly', 'seedream-v5-pro');
    assert.equal(comp2.model, 'nano-banana-2.1');

    const pairOk = ctx.selectedAbComparePair();
    assert.equal(pairOk.length, 2);
    assert.equal(pairOk[0].node.id, 'img-a');

    currentSelection = ['img-a', 'vid-c'];
    assert.equal(ctx.selectedAbComparePair(), null);
});
