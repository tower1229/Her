// Installed solely in the ephemeral, loopback-only test gateway.
const fs = require('node:fs');
const path = require('node:path');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
module.exports = {
  id: 'her-images-test',
  register(api) {
    api.registerImageGenerationProvider({
      id: 'her-images-test', label: 'Offline fixture', defaultModel: 'synthetic', models: ['synthetic'],
      capabilities: {
        generate: { maxCount: 1 },
        edit: { enabled: true, maxCount: 1, maxInputImages: 5, supportsResolution: true, supportsAspectRatio: true },
        geometry: { resolutions: ['2K'], aspectRatios: ['3:4'] },
      },
      isConfigured: () => true,
      async generateImage({ model, prompt, count, inputImages, resolution, aspectRatio }) {
        const same = inputImages.length === 1 && png.equals(inputImages[0].buffer);
        fs.appendFileSync(path.join(process.env.HER_MOCK_IMAGE_DIR, 'calls.jsonl'), JSON.stringify({ model, prompt, count, same, resolution, aspectRatio }) + '\n');
        if (fs.existsSync(path.join(process.env.HER_MOCK_IMAGE_DIR, 'broken'))) throw new Error('Synthetic provider failure');
        return { images: [{ buffer: png, mimeType: 'image/png' }], model };
      },
    });
  },
};
