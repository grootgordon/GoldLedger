// Produce a self-contained Xcode project from the reviewed files only.
// Exclude user state, local services, integration tests and signing settings.
const assert = require('node:assert/strict')
const {copyFile, lstat, mkdir, readFile, readdir, writeFile} = require('node:fs/promises')
const {dirname, join, resolve} = require('node:path')
const sharp = require('sharp')

const base = resolve(__dirname, '..')
const project = 'GoldLedgerOnline.xcodeproj'
const artwork = '../../ios/App/App/Assets.xcassets'
const resources = 'Resources/Assets.xcassets'

async function main() {
  const output = resolve(process.argv[2])
  // Require a new directory. Running locally must never replace an existing project.
  await mkdir(output, {mode:0o700})
  async function copy(source, name = source) {
    const file = resolve(base, source)
    assert.ok((await lstat(file)).isFile())
    const target = join(output, name)
    await mkdir(dirname(target), {recursive:true})
    await copyFile(file, target)
  }

  await copy('../../LICENSE', 'LICENSE')
  await copy('iOS.md', 'README.md')
  await copy('Resources/iOS.plist')
  await copy('Resources/PrivacyInfo.xcprivacy')
  await copy('Tests/UITests/LoginTests.swift')
  await copy(project + '/xcshareddata/xcschemes/GoldLedgerOnline.xcscheme')
  for (const name of await readdir(join(base, 'Sources'))) {
    if (name.endsWith('.swift')) await copy('Sources/' + name)
  }

  const pbx = project + '/project.pbxproj'
  let source = await readFile(join(base, pbx), 'utf8')
  for (const [before, after] of [[artwork, resources], ['../../LICENSE', 'LICENSE']]) {
    const marker = 'path = "' + before + '";'
    assert.equal(source.split(marker).length, 2)
    source = source.replace(marker, 'path = "' + after + '";')
  }
  assert.ok(!source.includes('../'))
  await writeFile(join(output, pbx), source, {flag:'wx'})

  const appIcon = '/AppIcon.appiconset/'
  await copy(artwork + '/Contents.json', resources + '/Contents.json')
  await copy(artwork + appIcon + 'Contents.json', resources + appIcon + 'Contents.json')
  const file = 'AppIcon-512@2x.png'
  const original = await readFile(resolve(base, artwork + appIcon + file))
  const metadata = await sharp(original).metadata()
  assert.equal(metadata.width, 1024)
  assert.equal(metadata.height, 1024)
  assert.ok((await sharp(original).stats()).isOpaque)
  // Drop only an unused, fully opaque channel in this build copy.
  const icon = await sharp(original).removeAlpha().png({compressionLevel:9}).toBuffer()
  const result = await sharp(icon).metadata()
  assert.equal(result.format, 'png')
  assert.equal(result.hasAlpha, false)
  assert.ok(!result.exif && !result.xmp && !result.icc)
  const pixels = value => sharp(value).ensureAlpha().raw().toBuffer()
  assert.ok((await pixels(original)).equals(await pixels(icon)))
  await writeFile(join(output, resources + appIcon + file), icon, {flag:'wx'})
  console.log('通过 · 独立 iOS 工程，1024 × 1024 像素图标无透明通道且与仓库图标逐像素一致')
}

main().catch(() => {
  console.error('iOS 工程准备失败，请检查目标目录、原始资源、工程路径与构建依赖。')
  process.exitCode = 1
})
