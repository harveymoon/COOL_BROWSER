// Render build/icon.svg into platform icons:
//   build/icon.png  — 1024x1024 master (linux + general use)
//   build/icon.ico  — multi-size ICO bundle (windows)
// Run with `node scripts/generate-icons.js` after editing icon.svg.

const sharp = require('sharp')
const pngToIco = require('png-to-ico')
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')
const svgPath = path.join(root, 'build/icon.svg')
const pngPath = path.join(root, 'build/icon.png')
const icoPath = path.join(root, 'build/icon.ico')

async function main() {
  const svg = fs.readFileSync(svgPath)

  // High density for crisp downsampling at small sizes.
  await sharp(svg, { density: 400 }).resize(1024, 1024).png().toFile(pngPath)
  console.log(`wrote ${pngPath}`)

  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const buffers = await Promise.all(
    sizes.map((s) => sharp(svg, { density: 400 }).resize(s, s).png().toBuffer()),
  )
  const ico = await pngToIco(buffers)
  fs.writeFileSync(icoPath, ico)
  console.log(`wrote ${icoPath} (sizes: ${sizes.join(', ')})`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
