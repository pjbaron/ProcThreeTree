// node forest.mjs           serves the forest and opens it in the default browser. Ctrl+C stops it.
//   --textures=DIR   uses another folder made by prepare_textures.py. --port=N   --no-open
// node forest.mjs --check   runs the automated check in headless Chrome and writes pictures to out/.
//   --part=pops|bare|shots|timing runs one part. All but timing can run at the same time.
// node forest.mjs --check --perf   times each part of a frame (median / 98% / worst ms).
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { build } from 'esbuild'
const here = import.meta.dirname,
  checking = process.argv.includes('--check')
const option = (name, other) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? other
const textures = resolve(option('textures', join(here, 'textures')))
if (!existsSync(join(textures, 'textures.json')))
  throw Error(`No textures.json in ${textures}. Make the folder with prepare_textures.py`)
const species = ['oak', 'pine', 'silver_birch', 'norway_spruce', 'european_beech', 'red_maple']
for (const s of species)
  if (!existsSync(join(here, 'trees', s, 'source.json')))
    throw Error(`No tree meshes for ${s}. README.md shows how to make them`)
const js = (
  await build({
    entryPoints: [join(here, 'forest_page.js')],
    bundle: true,
    write: false,
    format: 'esm',
    define: { SPECIES: JSON.stringify(species) },
  })
).outputFiles[0].text
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Forest LOD flight</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:#c3d3dc}canvas{display:block;cursor:grab}
#hud{position:fixed;left:12px;top:12px;padding:10px 14px;background:#10180fd0;color:#e9efe4;font:13px/1.5 system-ui,sans-serif;border-radius:6px;pointer-events:none}
#hud[hidden]{display:none}#mode{font-weight:600;font-size:15px}pre{margin:4px 0;font:12px/1.45 ui-monospace,Consolas,monospace}#keys{color:#b3c0aa;font-size:12px}</style>
<div id="hud"><div id="mode">Loading</div><pre id="stats"></pre><div id="keys"><b>1</b> 6 tiers &nbsp; <b>2</b> 10 tiers &nbsp; <b>F</b> cross-fade on/off &nbsp; <b>T</b> colour by tier &nbsp; <b>B</b> bare trees &nbsp; <b>L</b> sun shadows &nbsp; <b>K</b> clouds &nbsp; <b>V</b> grass &nbsp; <b>M</b> distance haze &nbsp; <b>G</b> walk on the ground &nbsp; <b>R</b> restart flight<br>
<b>Space</b> pause &nbsp; <b>Up/Down</b> speed &nbsp; <b>PgUp/PgDn</b> height &nbsp; <b>[ ]</b> LOD bias &nbsp; <b>, .</b> shorter/longer fade<br><b>W</b> wind &nbsp; <b>Drag</b> look &nbsp; <b>C</b> centre view &nbsp; <b>H</b> hide this</div></div>
<script type="module" src="/p.js"></script></html>`
let finish
const server = createServer(async (q, s) => {
  const url = q.url.split('?')[0]
  if (q.method === 'POST' && checking) {
    const b = []
    for await (const c of q) b.push(c)
    s.end('ok')
    if (url.startsWith('/save/'))
      (mkdirSync(join(here, 'out'), { recursive: true }),
        writeFileSync(join(here, 'out', url.slice(6).replace(/[^\w.]/g, '')), Buffer.concat(b)))
    else finish(JSON.parse(Buffer.concat(b)))
  } else if (url === '/p.js') {
    s.setHeader('Content-Type', 'text/javascript')
    s.end(js)
  } else if (/^\/trees\/\w+\/\w+\.(json|f32|u32)$/.test(url) && existsSync(join(here, url)))
    s.end(readFileSync(join(here, url)))
  else if (/^\/textures\/\w+\.(webp|json)$/.test(url) && existsSync(join(textures, basename(url)))) {
    s.setHeader('Content-Type', url.endsWith('.json') ? 'application/json' : 'image/webp')
    s.end(readFileSync(join(textures, basename(url))))
  } else if (url === '/') {
    s.setHeader('Content-Type', 'text/html')
    s.end(page)
  } else s.writeHead(404).end()
})
await new Promise((r, no) =>
  server.on('error', no).listen(checking ? 0 : +option('port', 8791), '127.0.0.1', r),
)
const url = `http://127.0.0.1:${server.address().port}/`
if (!checking) {
  console.log('Forest at ' + url + '  (Ctrl+C to stop)')
  if (!process.argv.includes('--no-open'))
    spawn({ win32: 'explorer.exe', darwin: 'open' }[process.platform] ?? 'xdg-open', [url], {
      stdio: 'ignore',
    })
} else {
  const { chromium } = await import('playwright-core')
  const p = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
    args: process.platform === 'win32' ? ['--use-angle=d3d11'] : [],
  })
  const timer = setTimeout(() => finish({ error: 'Timed out after 240 s' }), 240000)
  finish = (r) => {
    finish = () => {}
    clearTimeout(timer)
    p.close()
    server.close()
    server.closeAllConnections()
    if (r.error) {
      console.error(r.error)
      process.exitCode = 1
    } else {
      if (r.runs) console.table(r.runs)
      delete r.runs
      console.log(r)
    }
  }
  await (
    await p.newPage()
  ).goto(
    url +
      '?check' +
      (process.argv.includes('--perf') ? '&perf' : '') +
      (option('part') ? '&part=' + option('part') : ''),
  )
}
