const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { deflateSync } = require('node:zlib')

// Bitmap glyph masks for the fixed active-state preview. No runtime font dependency.
const glyphs = {
  "0": [10, 'AAAAAAAAAAAAAAAAAAAAHgAAPwAAc4AAY4AAYYAAYYAAYYAAYYAAY4AAc4AAPwAAHgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "1": [10, 'AAAAAAAAAAAAAAAAAAAABgAAHgAAPgAALgAADgAADgAADgAADgAADgAADgAADgAADgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "2": [10, 'AAAAAAAAAAAAAAAAAAAAHgAAPwAAA4AAA4AAA4AABwAADwAAHAAAOAAAcAAAf4AAf4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "3": [10, 'AAAAAAAAAAAAAAAAAAAAPgAAPwAAAwAAAwAABwAAHgAAHwAAA4AAA4AAQ4AAfwAAPgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "4": [10, 'AAAAAAAAAAAAAAAAAAAABwAABwAADwAADwAAGwAAMwAAMwAAYwAA/8AA/8AAAwAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "5": [10, 'AAAAAAAAAAAAAAAAAAAAPwAAPwAAMAAAMAAAPgAAPwAAA4AAA4AAA4AAAwAAfwAAPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "6": [10, 'AAAAAAAAAAAAAAAAAAAADwAAHwAAOAAAcAAAbwAAf4AAc4AAYYAAYYAAc4AAPwAAHgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "7": [10, 'AAAAAAAAAAAAAAAAAAAAf4AAf4AAA4AAAwAABgAABgAADAAADAAAHAAAGAAAGAAAOAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "8": [10, 'AAAAAAAAAAAAAAAAAAAAHgAAPwAAc4AAY4AAMwAAPgAAPwAAY4AAYYAAc4AAfwAAHgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "9": [10, 'AAAAAAAAAAAAAAAAAAAAHgAAPwAAc4AAY4AAYYAAc4AAf4AAPYAAA4AAQwAAfgAAPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "训": [16, 'AAAAAAAAAAAAAAAAIwYAczYAEzYAAzYA8zYAMzYAMzYAMzYAMzYAOzYAOzYANzYAJjYALjYABAYAAAAAAAAAAAAAAAAAAAAA'],
  "练": [16, 'AAAAAAAAAAAAEGAAOGAAM/4AMMAAaMAAb/AAebAAObAAMzAAM/4AfDAAYbwAAb4ADzYA4zMAAvIAAAAAAAAAAAAAAAAAAAAA'],
  "中": [16, 'AAAAAAAAAAAAAYAAAYAAAYAAAYAAf/4AYYYAYYYAYYYAYYYAf/4AYYYAAYAAAYAAAYAAAYAAAYAAAAAAAAAAAAAAAAAAAAAA'],
  "杠": [16, 'AAAAAAAAAAAAGAAAGf4AGDAA/DAAODAAODAAfDAAfjAA/jAA+jAAWDAAGDAAGDAAGDAAG/8AGAAAAAAAAAAAAAAAAAAAAAAA'],
  "铃": [16, 'AAAAAAAAAAAAMHAAMHAAfNgAYcgAw6wA/2YAMjIAMCAAM/4A/A4AMAwAMRwAMZgANHAAODgAIAgAAAAAAAAAAAAAAAAAAAAA'],
  "卧": [16, 'AAAAAAAAAAAAAAAAf7AAbjAAZDAAZDAAZDAAf7gAY7wAYb4AYbcAf7IAbjAAZDAAZDAAbjAAf7AAAAAAAAAAAAAAAAAAAAAA'],
  "推": [16, 'AAAAAAAAAAAAMbAAMbAAMZAA+/4AMxAAMxAANxAAN/4AOxAA8xAAMxAAM/4AMxAAMxAAM/8AYwAAAAAAAAAAAAAAAAAAAAAA'],
  "第": [16, 'AAAAAAAAAAAAGDAAP34AbNgARkgAP/4AAYYAAYYAP/4AMYAAYYAAf/4AD4YADYYAGYYAcbwAQYAAAAAAAAAAAAAAAAAAAAAA'],
  "组": [16, 'AAAAAAAAAAAAEAAAOf4AMYYAZ4YAb4YAff4AGYYAMYYAMYYAff4AYYYAAYYAHYYA/YYAQ/8AAAAAAAAAAAAAAAAAAAAAAAAA'],
  "继": [16, 'AAAAAAAAAAAAEBAAM5IAM9IAb9YAb1YA/xAAO/4AOzAAM3wAd/4Aa9cAe5IABxAAHwAAw/8AAAAAAAAAAAAAAAAAAAAAAAAA'],
  "续": [16, 'AAAAAAAAAAAAMDAAM/4AODAAbDAAT/8AeQMAMZIAMFIAcjAAYbAAeLAAQ/8ACHAAP9wAw4YAAgIAAAAAAAAAAAAAAAAAAAAA'],
  "已": [16, 'AAAAAAAAAAAAAAAAf/wAAAwAAAwAAAwAMAwAMAwAP/wAMAAAMAYAMAcAMAYAMAYAMAYAH/wAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "/": [8, 'AAAAAAAAAAAAAAAAAAAABgAABgAADAAADAAAHAAAGAAAGAAAMAAAMAAAYAAAYAAA4AAAwAAAwAAAAAAAAAAAAAAAAAAAAAAA'],
  " ": [5, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  ".": [5, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYAAAcAAAYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "k": [10, 'AAAAAAAAAAAAAAAAcAAAcAAAcAAAcAAAc4AAdwAAdwAAfgAAfAAAfgAAdwAAc4AAc4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  "g": [11, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHYAAP4AAc4AAYYAAYYAAYYAAc4AAf4AAPYAAAYAAQ4AAfwAAPgAAAAAAAAAAAAAA'],
  "×": [13, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEEAAGIAADYAABwAADwAADYAAGMAAEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
}
for (const mask of Object.values(glyphs)) mask[1] = Buffer.from(mask[1], 'base64')

const palette = {
  black: 0x000000, surface: 0x111316, border: 0x26282e, accent: 0xa3e635,
  ink: 0x0c0e12, pale: 0xf5f5f7, muted: 0x8e8e93, chip: 0x222429,
  halo: 0x22271d, track: 0x272a30, heart: 0xff453a, heartBg: 0x1e1113, heartBorder: 0x3a1b1e,
}
const width = 346
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function chunk(type, payload) {
  const name = Buffer.from(type)
  let crc = 0xffffffff
  for (const byte of Buffer.concat([name, payload])) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  const header = Buffer.alloc(4)
  const trailer = Buffer.alloc(4)
  header.writeUInt32BE(payload.length)
  trailer.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([header, name, payload, trailer])
}

function preview(height) {
  const compact = height === 168
  const stride = 1 + width * 3
  const scanlines = Buffer.alloc(stride * height)
  function pixel(x, y, color) {
    const index = y * stride + x * 3 + 1
    scanlines[index] = color >> 16
    scanlines[index + 1] = color >> 8
    scanlines[index + 2] = color
  }
  function rounded(x, y, w, h, radius, color, border = color) {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const edgeX = Math.max(radius - dx - 0.5, dx + radius + 0.5 - w, 0)
        const edgeY = Math.max(radius - dy - 0.5, dy + radius + 0.5 - h, 0)
        const distance = Math.hypot(edgeX, edgeY)
        if (distance > radius) continue
        pixel(x + dx, y + dy, distance > radius - 1 || dx === 0 || dy === 0 || dx === w - 1 || dy === h - 1 ? border : color)
      }
    }
  }
  function text(x, y, value, size, color) {
    const scale = size / 16
    for (const char of value) {
      const [advance, mask] = glyphs[char]
      for (let dy = 0; dy < Math.round(24 * scale); dy++) {
        for (let dx = 0; dx < Math.round(advance * scale); dx++) {
          const sx = Math.floor(dx / scale)
          const sy = Math.floor(dy / scale)
          if (mask[sy * 3 + (sx >> 3)] & (128 >> (sx % 8))) pixel(x + dx, y + dy, color)
        }
      }
      x += Math.round(advance * scale)
    }
  }
  function arrow(x, y) {
    rounded(x, y + 5, 11, 2, 1, palette.ink)
    for (let step = 0; step < 6; step++) {
      pixel(x + 5 + step, y + step, palette.ink)
      pixel(x + 6 + step, y + step, palette.ink)
      pixel(x + 5 + step, y + 11 - step, palette.ink)
    }
  }
  const p = palette
  const inset = compact ? 10 : 14
  const left = compact ? 27 : 31
  const header = compact ? 21 : 33
  rounded(14, inset, 318, height - 2 * inset, 26, p.surface, p.border)
  rounded(left, header + 3, 18, 18, 9, p.halo)
  rounded(left + 5, header + 8, 8, 8, 4, p.accent)
  text(left + 25, header, '训练中', 15, p.accent)
  rounded(252, header, 61, 24, 12, p.heartBg, p.heartBorder)
  rounded(260, header + 6, 7, 7, 3, p.heart)
  rounded(265, header + 6, 7, 7, 3, p.heart)
  for (let line = 0; line < 6; line++) {
    for (let i = line; i < 11 - line; i++) pixel(261 + i, header + 11 + line, p.heart)
  }
  text(279, header + 1, '118', 13, p.heart)

  const main = compact ? 58 : 105
  text(left, main, '杠铃卧推', compact ? 19 : 22, p.pale)
  const chipY = main + (compact ? 33 : 48)
  rounded(left, chipY, compact ? 68 : 82, 24, 8, p.chip)
  text(left + 6, chipY + 1, '第 3/4 组', compact ? 11 : 14, p.muted)
  text(left + (compact ? 74 : 93), chipY - 2, '62.5 kg × 8', compact ? 13 : 19, p.pale)
  const progressY = chipY + (compact ? 32 : 43)
  const trackWidth = compact ? 151 : 245
  rounded(left, progressY, trackWidth, 6, 3, p.track)
  rounded(left, progressY, Math.round(trackWidth * 6 / 13), 6, 3, p.accent)
  text(left + trackWidth + 7, progressY - 5, '6/13', 12, p.muted)

  const button = compact ? { x: 222, y: 73, w: 94, h: 46 } : { x: 31, y: 263, w: 284, h: 52 }
  rounded(button.x, button.y, button.w, button.h, button.h / 2, p.accent)
  const textX = button.x + (compact ? 14 : 100)
  text(textX, button.y + (compact ? 13 : 14), '继续训练', compact ? 13 : 17, p.ink)
  arrow(textX + (compact ? 57 : 78), button.y + (compact ? 17 : 20))

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 2], 8)
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))])
}

for (const [size, height] of [['2x2', 346], ['2x1', 168]]) {
  const filename = join(__dirname, '../src/widgets/TrainingCard/assets', 'preview-' + size + '.png')
  const png = preview(height)
  writeFileSync(filename, png)
  console.log(size + ' ' + width + 'x' + height + ' ' + png.length + ' bytes')
}
