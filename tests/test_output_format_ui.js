const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const smartCanvasSrc = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas.js'), 'utf8');
const onlineHtml = fs.readFileSync(path.join(__dirname, '../static/online.html'), 'utf8');

function extractBlock(startMarker, endMarker){
    const start = smartCanvasSrc.indexOf(startMarker);
    assert.notEqual(start, -1, 'Missing marker: ' + startMarker);
    const end = smartCanvasSrc.indexOf(endMarker, start);
    assert.notEqual(end, -1, 'Missing end marker: ' + endMarker);
    return smartCanvasSrc.slice(start, end);
}

function createHarness(){
    const providers = [
        { id: 'grsai', name: 'Grsai API', base_url: 'https://grsai.dakka.com.cn', image_request_mode: 'grsai' },
        { id: 'soonstudio', name: 'SoonStudio', base_url: 'https://api.soonstudio.ai/v1', image_request_mode: 'openai' },
        { id: 'comfly', name: 'Comfly', base_url: 'https://ai.comfly.org/v1', image_request_mode: 'openai' },
    ];
    const ctx = vm.createContext({
        URL,
        window: { location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/smart-canvas' } },
        apiProviderById: id => providers.find(p => p.id === id) || null,
        tr: k => k,
        escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        escapeAttr: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        settings: { provider_id: 'soonstudio', model: 'gpt-image-2.6-sunburst', outputFormat: 'png', gifFrameCount: 9, gifFrameDurationMs: 200 },
    });

    const helperChunk = extractBlock('function smartApiResolutionOptions(', 'function mediaItemForStorage(');
    const renderChunk = extractBlock('function renderOutputFormatControl(', 'function renderCountVisualControl(');
    const previewChunk = extractBlock('function smartOriginalMediaUrl(', 'function smartPreviewImgHtml(');
    vm.runInContext(helperChunk + '\n' + renderChunk + '\n' + previewChunk, ctx);
    return ctx;
}

test('smartApiOutputFormatProfile matches verified Grsai and SoonStudio capabilities', () => {
    const ctx = createHarness();

    assert.deepEqual(Array.from(ctx.smartApiOutputFormatProfile('grsai', 'gpt-image-2.6').formats), ['png', 'gif', 'svg']);
    assert.deepEqual(Array.from(ctx.smartApiOutputFormatProfile('grsai', 'gpt-image-2.6-sunburst').formats), ['png', 'gif']);
    assert.deepEqual(Array.from(ctx.smartApiOutputFormatProfile('grsai', 'gpt-image-2.6-flare').formats), ['png', 'gif']);
    assert.equal(ctx.smartApiOutputFormatProfile('grsai', 'gpt-image-2.5-sunburst'), null);
    assert.equal(ctx.smartApiOutputFormatProfile('grsai', 'nano-banana-2'), null);

    const soonSunburst = ctx.smartApiOutputFormatProfile('soonstudio', 'gpt-image-2.6-sunburst');
    assert.deepEqual(Array.from(soonSunburst.formats), ['png', 'jpeg', 'webp', 'gif', 'svg']);
    assert.equal(soonSunburst.supportsGifTiming, true);
    assert.equal(soonSunburst.gifMaxFrames, 16);
    assert.equal(soonSunburst.svgSingleOnly, true);

    const soon26 = ctx.smartApiOutputFormatProfile('soonstudio', 'gpt-image-2.6');
    assert.deepEqual(Array.from(soon26.formats), ['png', 'jpeg', 'webp', 'gif']);
    assert.equal(soon26.supportsGifTiming, true);
    assert.equal(soon26.gifMaxFrames, 64);

    const soonSeedream = ctx.smartApiOutputFormatProfile('soonstudio', 'seedream-v5.5');
    assert.deepEqual(Array.from(soonSeedream.formats), ['png', 'jpeg']);
    assert.equal(ctx.smartApiOutputFormatProfile('comfly', 'gpt-image-2.6-sunburst'), null);

    // Nano Banana 3 & fixed-res Grsai / Seedream / GPT-Image-2 options
    assert.equal(ctx.smartApiOutputFormatProfile('grsai', 'nano-banana-3'), null);
    const soonNb3 = ctx.smartApiOutputFormatProfile('soonstudio', 'gemini-nano-banana-3');
    assert.deepEqual(Array.from(soonNb3.formats), ['png', 'jpeg', 'webp', 'svg']);
    assert.equal(soonNb3.supportsGifTiming, false);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('soonstudio', 'gemini-nano-banana-3')), ['1k', '2k', '4k', '8k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('grsai', 'nano-banana-3')), ['1k', '2k', '4k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('grsai', 'nano-banana-2-cl')), ['1k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('grsai', 'nano-banana-2-2k-cl')), ['2k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('grsai', 'nano-banana-2-4k-cl')), ['4k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('grsai', 'nano-banana-pro-4k-vip')), ['4k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('grsai', 'gpt-image-2')), ['1k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('grsai', 'gpt-image-2.6')), ['1k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('soonstudio', 'gpt-image-2.6')), ['1k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('soonstudio', 'seedream-v5-pro')), ['1k', '2k']);
    assert.deepEqual(Array.from(ctx.smartApiResolutionOptions('soonstudio', 'seedream-v5.5')), ['1k', '1.5k', '2k']);

    assert.equal(ctx.supportsExtendedQuality('gpt-image-2.5-sunburst', 'grsai'), true);
    assert.equal(ctx.supportsExtendedQuality('gpt-image-2.6-sunburst', 'grsai'), false);
    assert.equal(ctx.supportsExtendedQuality('gpt-image-2-vip', 'grsai'), false);
    assert.equal(ctx.supportsExtendedQuality('gpt-image-2.5-flare', 'grsai'), false);
    assert.equal(ctx.supportsExtendedQuality('gpt-image-2.6-flare', 'grsai'), false);
    assert.equal(ctx.supportsExtendedQuality('gpt-image-2.6-sunburst', 'soonstudio'), true);
});

test('normalizeSmartOutputFormatSettings clamps formats and GIF timing', () => {
    const ctx = createHarness();

    const s1 = { provider_id: 'grsai', model: 'gpt-image-2.6-sunburst', outputFormat: 'svg' };
    ctx.normalizeSmartOutputFormatSettings(s1);
    assert.equal(s1.outputFormat, 'png');

    const s2 = { provider_id: 'soonstudio', model: 'gpt-image-2.6-sunburst', outputFormat: 'gif', gifFrameCount: 99, gifFrameDurationMs: 124 };
    ctx.normalizeSmartOutputFormatSettings(s2);
    assert.equal(s2.outputFormat, 'gif');
    assert.equal(s2.gifFrameCount, 16);
    assert.equal(s2.gifFrameDurationMs, 120);
});

test('renderOutputFormatControl renders format pill and SoonStudio GIF timing inputs', () => {
    const ctx = createHarness();
    ctx.settings = { provider_id: 'soonstudio', model: 'gpt-image-2.6-sunburst', outputFormat: 'gif', gifFrameCount: 12, gifFrameDurationMs: 250 };
    const html = ctx.renderOutputFormatControl();
    assert.ok(html.includes('output-format-control'));
    assert.ok(html.includes('GIF · 12f'));
    assert.ok(html.includes('data-param="gifFrameCount"'));
    assert.ok(html.includes('data-param="gifFrameDurationMs"'));

    ctx.settings = { provider_id: 'grsai', model: 'gpt-image-2.6-sunburst', outputFormat: 'gif', gifFrameCount: 9, gifFrameDurationMs: 200 };
    const grsaiHtml = ctx.renderOutputFormatControl();
    assert.ok(grsaiHtml.includes('output-format-control'));
    assert.ok(!grsaiHtml.includes('data-param="gifFrameCount"'));

    ctx.settings = { provider_id: 'grsai', model: 'nano-banana-2', outputFormat: 'png' };
    assert.equal(ctx.renderOutputFormatControl(), '');
});

test('smartMediaPreviewUrl keeps local GIF and SVG direct without static thumbnail flattening', () => {
    const ctx = createHarness();
    ctx.displayMediaUrl = item => (typeof item === 'string' ? item : item?.url || '');
    ctx.outputUrlLooksVideo = () => false;
    assert.equal(ctx.smartMediaPreviewUrl('/assets/output/demo.gif'), '/assets/output/demo.gif');
    assert.equal(ctx.smartMediaPreviewUrl('/assets/output/vector.svg'), '/assets/output/vector.svg');
    assert.equal(ctx.smartMediaPreviewUrl('/assets/output/photo.png'), '/api/media-preview?w=512&url=%2Fassets%2Foutput%2Fphoto.png');
});

test('online.html wires outputFormat selector, gif timing inputs, and request payload', () => {
    assert.ok(onlineHtml.includes('id="outputFormatSelect"'));
    assert.ok(onlineHtml.includes('id="gifTimingField"'));
    assert.ok(onlineHtml.includes('reqBody.output_format = outputFormat'));
    assert.ok(onlineHtml.includes('reqBody.frame_count ='));
    assert.ok(onlineHtml.includes('reqBody.frame_duration_ms ='));
    assert.ok(onlineHtml.includes("ml.includes('nano-banana-3')"));
    assert.ok(onlineHtml.includes("['8192x8192', '8k']"));
});
