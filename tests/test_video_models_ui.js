const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const smartCanvasSrc = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas.js'), 'utf8');
const smartCanvasHtml = fs.readFileSync(path.join(__dirname, '../static/smart-canvas.html'), 'utf8');

function extractBlock(startMarker, endMarker){
    const start = smartCanvasSrc.indexOf(startMarker);
    assert.notEqual(start, -1, 'Missing start marker: ' + startMarker);
    const end = smartCanvasSrc.indexOf(endMarker, start);
    assert.notEqual(end, -1, 'Missing end marker: ' + endMarker);
    return smartCanvasSrc.slice(start, end);
}

function createHarness(initialSettings = {}){
    const providers = [
        {
            id: 'grsai',
            name: 'Grsai API',
            video_models: ['happywan', 'minimax-h3'],
            model_names: {},
        },
        {
            id: 'soonstudio',
            name: 'SoonStudio',
            video_models: [
                'klingai:kling-video@4.5-preview',
                'alibaba:happywan@0',
                'bytedance/seedance-2.5-flash',
            ],
            model_names: {
                'klingai:kling-video@4.5-preview': 'Kling 4.5 Preview',
                'alibaba:happywan@0': 'HappyWan',
                'bytedance/seedance-2.5-flash': 'Seedance 2.5 Flash',
            },
        },
    ];
    const ctx = vm.createContext({
        providers,
        videoApiProviders: () => providers,
        providerVideoModels: (p) => (p && Array.isArray(p.video_models)) ? p.video_models : [],
        escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        escapeAttr: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        tr: k => k,
        videoProviderHasReadyModels: () => true,
        settings: Object.assign({
            videoProvider: 'soonstudio',
            videoModel: 'alibaba:happywan@0',
            videoDuration: 5,
            videoResolution: '720p',
            videoAspectRatio: '16:9',
        }, initialSettings),
    });

    const block = extractBlock('function videoProviderById(', 'function optionHtml(');
    vm.runInContext(block, ctx);
    return ctx;
}

test('videoModelDisplayLabel uses friendly labels for SoonStudio and preserves raw model IDs in data attributes', () => {
    const ctx = createHarness();
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'klingai:kling-video@4.5-preview'), 'Kling 4.5 Preview');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'alibaba:happywan@0'), 'HappyWan');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'bytedance/seedance-2.5-flash'), 'Seedance 2.5 Flash');
    assert.equal(ctx.videoModelDisplayLabel('grsai', 'happywan'), 'happywan');
    assert.equal(ctx.videoModelDisplayLabel('grsai', 'minimax-h3'), 'minimax-h3');

    const html = ctx.renderVideoModelControl([
        'klingai:kling-video@4.5-preview',
        'alibaba:happywan@0',
        'bytedance/seedance-2.5-flash',
    ]);
    assert.match(html, /data-smart-value="klingai:kling-video@4\.5-preview"[^>]*><span>Kling 4\.5 Preview<\/span></);
    assert.match(html, /data-smart-value="alibaba:happywan@0"[^>]*><span>HappyWan<\/span></);
    assert.match(html, /data-smart-value="bytedance\/seedance-2\.5-flash"[^>]*><span>Seedance 2\.5 Flash<\/span></);
});

test('renderVideoResolutionControl shows model-specific resolutions and clears unsupported values', () => {
    // minimax-h3 -> 480p / 768p / 1080p (<=10s), clears 720p if selected
    const ctxMm = createHarness({
        videoProvider: 'grsai',
        videoModel: 'minimax-h3',
        videoResolution: '720p',
    });
    const mmHtml = ctxMm.renderVideoResolutionControl();
    assert.equal(ctxMm.settings.videoResolution, '');
    assert.match(mmHtml, /data-smart-value="480p"/);
    assert.match(mmHtml, /data-smart-value="768p"/);
    assert.match(mmHtml, /data-smart-value="1080p"/);
    assert.doesNotMatch(mmHtml, /data-smart-value="720p"/);

    // HappyWan (SoonStudio & Grsai) -> 自动 (720P), 480p, 720p, 1080p
    const ctxSoonHw = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'alibaba:happywan@0',
        videoResolution: '',
    });
    const soonHwHtml = ctxSoonHw.renderVideoResolutionControl();
    assert.match(soonHwHtml, /自动 \(720P\)/);
    assert.match(soonHwHtml, /data-smart-value="480p"/);
    assert.match(soonHwHtml, /data-smart-value="720p"/);
    assert.match(soonHwHtml, /data-smart-value="1080p"/);

    const ctxGrsaiHw = createHarness({
        videoProvider: 'grsai',
        videoModel: 'happywan',
        videoResolution: '',
    });
    const grsaiHwHtml = ctxGrsaiHw.renderVideoResolutionControl();
    assert.match(grsaiHwHtml, /自动 \(720P\)/);

    // Kling 4.5 Preview -> 480p / 1080p
    const ctxKling = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'klingai:kling-video@4.5-preview',
        videoResolution: '720p',
    });
    const klingHtml = ctxKling.renderVideoResolutionControl();
    assert.equal(ctxKling.settings.videoResolution, '');
    assert.match(klingHtml, /data-smart-value="480p"/);
    assert.match(klingHtml, /data-smart-value="1080p"/);
    assert.doesNotMatch(klingHtml, /data-smart-value="720p"/);

    // Seedance 2.5 Flash -> 480p / 720p (no 1080p)
    const ctxSeedance = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'bytedance/seedance-2.5-flash',
        videoResolution: '1080p',
    });
    const sdHtml = ctxSeedance.renderVideoResolutionControl();
    assert.equal(ctxSeedance.settings.videoResolution, '');
    assert.match(sdHtml, /data-smart-value="480p"/);
    assert.match(sdHtml, /data-smart-value="720p"/);
    assert.doesNotMatch(sdHtml, /data-smart-value="1080p"/);
});

test('videoModelDurationSpec & renderVideoDurationControl clamp duration limits per model and resolution', () => {
    // minimax-h3 1080p -> max 10s
    const ctxMm1080 = createHarness({
        videoProvider: 'grsai',
        videoModel: 'minimax-h3',
        videoResolution: '1080p',
        videoDuration: 15,
    });
    const mmHtml = ctxMm1080.renderVideoDurationControl();
    assert.equal(ctxMm1080.settings.videoDuration, 10);
    assert.match(mmHtml, /min="1" max="10"/);

    // happywan -> 2..45s
    const ctxHw = createHarness({
        videoProvider: 'grsai',
        videoModel: 'happywan',
        videoDuration: 45,
    });
    const hwHtml = ctxHw.renderVideoDurationControl();
    assert.equal(ctxHw.settings.videoDuration, 45);
    assert.match(hwHtml, /min="2" max="45"/);
    assert.match(hwHtml, /data-smart-value="45"/);

    // kling 4.5 -> 3..45s
    const ctxKl = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'klingai:kling-video@4.5-preview',
        videoDuration: 1,
    });
    const klHtml = ctxKl.renderVideoDurationControl();
    assert.equal(ctxKl.settings.videoDuration, 3);
    assert.match(klHtml, /min="3" max="45"/);

    // seedance-2.5-flash -> 4..30s
    const ctxSd = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'bytedance/seedance-2.5-flash',
        videoDuration: 30,
    });
    const sdHtml = ctxSd.renderVideoDurationControl();
    assert.equal(ctxSd.settings.videoDuration, 30);
    assert.match(sdHtml, /min="4" max="30"/);
});

test('smart-canvas.html bumps smart-canvas.js cache version and runApiVideoGeneration uses durSpec & happywan 10 audios', () => {
    assert.match(smartCanvasHtml, /smart-canvas\.js\?v=[0-9.]+/);
    assert.match(smartCanvasSrc, /videoModelDurationSpec\(runSettings\.videoModel,\s*runSettings\.videoResolution\)/);
    assert.match(smartCanvasSrc, /happywan\/i\.test\(runSettings\.videoModel \|\| ''\) \? 10 : 3/);
    assert.match(smartCanvasSrc, /function renderApiVideoParams\(\)[\s\S]*?renderVideoCapabilityToggles\(settings\.videoProvider,\s*settings\.videoModel\)/);
    assert.match(smartCanvasSrc, /function renderVolcengineVideoParams\(\)[\s\S]*?renderVideoCapabilityToggles\('volcengine',\s*settings\.videoModel\)/);
    assert.match(smartCanvasSrc, /const caps = videoModelCapabilities\(runSettings\.videoProvider \|\| 'comfly',\s*runSettings\.videoModel \|\| 'veo3-fast'\)/);
    assert.match(smartCanvasSrc, /generate_audio:\s*Boolean\(caps\.generateAudio && runSettings\.videoGenerateAudio\)/);
});

test('videoModelCapabilities and renderVideoCapabilityToggles adapt switches per provider and model', () => {
    const ctx = createHarness();

    // SoonStudio Kling 4.5 Preview -> ONLY 首尾帧
    const klingCaps = ctx.videoModelCapabilities('soonstudio', 'klingai:kling-video@4.5-preview');
    assert.equal(klingCaps.frameRoles, true);
    assert.equal(klingCaps.generateAudio, false);
    assert.equal(klingCaps.enhancePrompt, false);
    assert.equal(klingCaps.enableUpsample, false);
    assert.equal(klingCaps.multimodal, false);
    assert.equal(klingCaps.cameraFixed, false);
    assert.equal(klingCaps.watermark, false);
    assert.equal(klingCaps.trustedAsset, false);
    const klingToggles = ctx.renderVideoCapabilityToggles('soonstudio', 'klingai:kling-video@4.5-preview');
    assert.match(klingToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(klingToggles, /videoGenerateAudio|videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoMultimodal|videoTrustedAsset/);

    // SoonStudio HappyWan -> 生成音频 + 首尾帧
    const soonHwToggles = ctx.renderVideoCapabilityToggles('soonstudio', 'alibaba:happywan@0');
    assert.match(soonHwToggles, /videoGenerateAudio/);
    assert.match(soonHwToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(soonHwToggles, /videoMultimodal|videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoTrustedAsset/);

    // SoonStudio Seedance 2.5 Flash -> 生成音频 + 全能参考 + 首尾帧
    const sdToggles = ctx.renderVideoCapabilityToggles('soonstudio', 'bytedance/seedance-2.5-flash');
    assert.match(sdToggles, /videoGenerateAudio/);
    assert.match(sdToggles, /videoMultimodal/);
    assert.match(sdToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(sdToggles, /videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoTrustedAsset/);

    // Grsai MiniMax H3 -> 提示词增强 + 首尾帧
    const mmToggles = ctx.renderVideoCapabilityToggles('grsai', 'minimax-h3');
    assert.match(mmToggles, /videoEnhancePrompt/);
    assert.match(mmToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(mmToggles, /videoGenerateAudio|videoEnableUpsample|videoCameraFixed|videoWatermark|videoMultimodal|videoTrustedAsset/);

    // Grsai HappyWan -> 生成音频 + 首尾帧
    const grsaiHwToggles = ctx.renderVideoCapabilityToggles('grsai', 'happywan');
    assert.match(grsaiHwToggles, /videoGenerateAudio/);
    assert.match(grsaiHwToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(grsaiHwToggles, /videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoMultimodal|videoTrustedAsset/);

    // Volcengine -> 生成音频 + 镜头固定 + 水印 + 全能参考 + 首尾帧 + 可信素材 (no enhancePrompt/enableUpsample)
    const volcToggles = ctx.renderVideoCapabilityToggles('volcengine', 'doubao-seedance-2.0');
    assert.match(volcToggles, /videoGenerateAudio/);
    assert.match(volcToggles, /videoCameraFixed/);
    assert.match(volcToggles, /videoWatermark/);
    assert.match(volcToggles, /videoMultimodal/);
    assert.match(volcToggles, /videoUseFrameRoles/);
    assert.match(volcToggles, /videoTrustedAsset/);
    assert.doesNotMatch(volcToggles, /videoEnhancePrompt|videoEnableUpsample/);

    // Generic relay fallback (comfly) keeps full toggle set
    const comflyToggles = ctx.renderVideoCapabilityToggles('comfly', 'veo3-fast');
    assert.match(comflyToggles, /videoEnhancePrompt/);
    assert.match(comflyToggles, /videoEnableUpsample/);
    assert.match(comflyToggles, /videoGenerateAudio/);
    assert.match(comflyToggles, /videoCameraFixed/);
    assert.match(comflyToggles, /videoWatermark/);
    assert.match(comflyToggles, /videoMultimodal/);
    assert.match(comflyToggles, /videoUseFrameRoles/);
    assert.match(comflyToggles, /videoTrustedAsset/);
});
