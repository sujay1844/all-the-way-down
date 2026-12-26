// Bundles everything into one self-contained page: dist/index.html
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const P = process.env.PROGRAMS ?? 'programs';
const text = f => readFileSync(f, 'utf8'), b64 = f => readFileSync(f).toString('base64');
const define = { CHIP_DATA: JSON.stringify(b64('assets/chip.bin.gz')) };
define.SOURCES = JSON.stringify(JSON.parse(text(`${P}/manifest.json`)).order.map(name => ({ name, text: text(`${P}/${name}`) })));
const r = await Bun.build({ entrypoints: ['src/view/main.js'], target: 'browser', format: 'esm', define });
if (!r.success) { console.error(r.logs.join('\n')); process.exit(1); }
const js = (await r.outputs[0].text()).replaceAll('</script', '<\\/script');
const html = text('src/view/index.html').replace('/*CSS*/', () => text('src/view/style.css')).replace('/*ICON*/', b64('assets/favicon.svg')).replace('/*JS*/', () => js);
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', html);
console.log(`dist/index.html ${(html.length / 1e6).toFixed(2)} MB`);
