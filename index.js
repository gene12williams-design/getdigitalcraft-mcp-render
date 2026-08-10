#!/usr/bin/env node
// MCP server for the GetDigitalCraft render service.
//
// Why this exists: the Bazaar catalogs endpoints but does not distribute them.
// Measured across the whole directory, endpoints with many unique payers and
// ~1 call each earn about a dollar a month — being browsed is not being used.
// The revenue sits with services an operator deliberately wired into a loop.
// MCP is where that wiring happens, so the capability ships as a tool an agent
// can install, not only as a row in a catalog.
//
// The wallet key is supplied by whoever runs this, through the environment. It
// is never bundled: receiving money needs only a public address, and a key that
// can move funds should not travel with a distributable file.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { privateKeyToAccount } from 'viem/accounts';

const BASE = process.env.X402_RENDER_URL || 'https://x402render-u5vwpxpyua-uc.a.run.app';
const KEY = process.env.X402_PRIVATE_KEY;
const CHAIN = 'eip155:8453';   // Base mainnet

const FORMATS = {
  'instagram-square':   '1080x1080 Instagram square post',
  'instagram-portrait': '1080x1350 Instagram portrait post',
  'instagram-story':    '1080x1920 Instagram or TikTok story',
  'facebook-feed':      '1200x630 Facebook feed image',
  'og-image':           '1200x630 Open Graph link preview card',
  'twitter-card':       '1200x675 X / Twitter card',
  'linkedin-post':      '1200x627 LinkedIn post image',
  'pinterest-pin':      '1000x1500 Pinterest pin',
  'youtube-thumbnail':  '1280x720 YouTube thumbnail',
  'quote-card':         '1080x1080 quote or testimonial card',
};
const BUNDLES = {
  'social-set':    '$0.75 — instagram-square, instagram-story, twitter-card',
  'launch-kit':    '$1.25 — og-image, twitter-card, linkedin-post, youtube-thumbnail',
  'campaign-pack': '$2.00 — all ten formats',
};

const SPEC_PROPS = {
  headline: { type: 'string', description: 'Main text. Use \\n for line breaks. Required.' },
  kicker:   { type: 'string', description: 'Small uppercase label above the headline' },
  bullets:  { type: 'array', items: { type: 'string' }, description: 'Up to ~4 short bullet lines' },
  cta:      { type: 'string', description: 'Call to action, rendered in a dark block' },
  url:      { type: 'string', description: 'Domain shown under the call to action' },
  accent:   { type: 'string', description: 'Accent colour as hex, e.g. #d8232f' },
  bg:       { type: 'string', description: 'Background colour as hex' },
  ink:      { type: 'string', description: 'Text colour as hex' },
};

// Built lazily so the server still starts, lists tools, and explains itself
// when no key is configured. Only paying needs the key.
let payingFetch = null;
function pay() {
  if (!KEY) throw new Error(
    'X402_PRIVATE_KEY is not set. This server pays per call in USDC on Base. ' +
    'Set X402_PRIVATE_KEY to a funded wallet key to enable rendering.');
  if (!payingFetch) {
    const account = privateKeyToAccount(KEY.startsWith('0x') ? KEY : `0x${KEY}`);
    payingFetch = wrapFetchWithPayment(fetch, new x402Client().register(CHAIN, new ExactEvmScheme(account)));
  }
  return payingFetch;
}

async function post(slug, spec) {
  const res = await pay()(`${BASE}/${slug}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(spec),
  });
  if (res.status === 402) throw new Error(
    'Payment did not settle — the wallet is most likely out of USDC on Base.');
  if (!res.ok) throw new Error(`${slug} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

const server = new Server(
  { name: 'getdigitalcraft-render', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'render_image',
      description:
        'Render a social image with exact typography and return the PNG. The text in the output ' +
        'is exactly the text supplied — unlike diffusion image models, which garble lettering. ' +
        'Deterministic: the same spec always produces the same pixels. Costs $0.03 in USDC per call.',
      inputSchema: {
        type: 'object',
        required: ['format', 'headline'],
        properties: {
          format: { type: 'string', enum: Object.keys(FORMATS),
            description: Object.entries(FORMATS).map(([k, v]) => `${k}: ${v}`).join('; ') },
          ...SPEC_PROPS,
        },
      },
    },
    {
      name: 'render_bundle',
      description:
        'Render one spec into a whole set of platform formats in a single paid call, and return ' +
        'every PNG. Cheaper and fewer round trips than rendering each format separately.',
      inputSchema: {
        type: 'object',
        required: ['bundle', 'headline'],
        properties: {
          bundle: { type: 'string', enum: Object.keys(BUNDLES),
            description: Object.entries(BUNDLES).map(([k, v]) => `${k}: ${v}`).join('; ') },
          ...SPEC_PROPS,
        },
      },
    },
    {
      name: 'list_formats',
      description: 'List available formats, bundles and prices. Free — makes no payment.',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async req => {
  const { name, arguments: args = {} } = req.params;
  try {
    if (name === 'list_formats') {
      return { content: [{ type: 'text', text: JSON.stringify({
        formats: FORMATS, bundles: BUNDLES, pricePerImage: '$0.03',
        network: 'Base mainnet, USDC', walletConfigured: !!KEY }, null, 2) }] };
    }

    if (name === 'render_image') {
      const { format, ...spec } = args;
      if (!FORMATS[format]) throw new Error(`format must be one of: ${Object.keys(FORMATS).join(', ')}`);
      if (!spec.headline) throw new Error('headline is required');
      const res = await post(format, spec);
      const png = Buffer.from(await res.arrayBuffer());
      return { content: [
        { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
        { type: 'text', text: `Rendered ${format} (${FORMATS[format]}), ${(png.length / 1024).toFixed(0)}KB. Paid $0.03 USDC.` },
      ] };
    }

    if (name === 'render_bundle') {
      const { bundle, ...spec } = args;
      if (!BUNDLES[bundle]) throw new Error(`bundle must be one of: ${Object.keys(BUNDLES).join(', ')}`);
      if (!spec.headline) throw new Error('headline is required');
      const json = await (await post(bundle, spec)).json();
      const content = (json.images || []).map(im => ({
        type: 'image', data: im.png_base64, mimeType: 'image/png',
      }));
      content.push({ type: 'text',
        text: `Rendered ${json.count} formats: ${(json.images || []).map(i => i.format).join(', ')}.` });
      return { content };
    }

    throw new Error(`unknown tool: ${name}`);
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: String(err.message) }] };
  }
});

await server.connect(new StdioServerTransport());
console.error(`getdigitalcraft-render MCP server ready — ${BASE}${KEY ? '' : ' (no wallet key set; rendering disabled)'}`);
