// Resolve the actual iOS build graph. A loose file reference alone does not
// mean that Xcode compiles the file or copies a required resource.
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const { existsSync, readFileSync, readdirSync } = require('node:fs')
const { resolve } = require('node:path')

const prepared = process.argv[2]
process.chdir(prepared ? resolve(prepared) : resolve(__dirname, '..'))
const project = 'GoldLedgerOnline.xcodeproj/'
const bundle = 'org.goldledger.online.native.'
const plist = path => JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path]))

function run() {
  const { objects, rootObject } = plist(project + 'project.pbxproj')
  const get = (id, isa) => {
    const item = objects[id]
    assert.equal(item.isa, isa)
    return item
  }
  const root = get(rootObject, 'PBXProject')
  assert.equal(root.targets.length, 2)
  const target = get(root.targets[0], 'PBXNativeTarget')
  const tests = get(root.targets[1], 'PBXNativeTarget')
  assert.equal(target.productType, 'com.apple.product-type.application')
  assert.equal(target.name, 'GoldLedgerOnline')
  const product = get(target.productReference, 'PBXFileReference')
  assert.equal(product.path, 'GoldLedgerOnline.app')
  assert.deepEqual(target.dependencies, [])
  assert.equal(tests.name, 'GoldLedgerOnlineUITests')
  assert.equal(tests.productType, 'com.apple.product-type.bundle.ui-testing')
  assert.equal(get(tests.productReference, 'PBXFileReference').path, tests.name + '.xctest')
  assert.equal(tests.dependencies.length, 1)
  const dependency = get(tests.dependencies[0], 'PBXTargetDependency')
  assert.equal(dependency.target, root.targets[0])
  assert.equal(get(dependency.targetProxy, 'PBXContainerItemProxy').remoteGlobalIDString, root.targets[0])
  assert.equal(root.attributes.TargetAttributes[root.targets[1]].TestTargetID, root.targets[0])
  const phases = target.buildPhases.map(id => objects[id])
  assert.deepEqual(phases.map(it => it.isa).sort(),
    ['PBXFrameworksBuildPhase', 'PBXResourcesBuildPhase', 'PBXSourcesBuildPhase'])
  const paths = (isa, group = phases) => group.find(phase => phase.isa === isa).files.map(ref => {
    const file = get(get(ref, 'PBXBuildFile').fileRef, 'PBXFileReference')
    assert.ok(existsSync(file.path))
    return file.path
  }).sort()

  const declared = readdirSync('Sources').filter(it => it.endsWith('.swift')).map(it => 'Sources/' + it).sort()
  assert.deepEqual(paths('PBXSourcesBuildPhase'), declared)
  assert.deepEqual(paths('PBXResourcesBuildPhase'), prepared ?
    ['LICENSE', 'Resources/Assets.xcassets', 'Resources/PrivacyInfo.xcprivacy'] :
    ['../../LICENSE', '../../ios/App/App/Assets.xcassets', 'Resources/PrivacyInfo.xcprivacy'])
  assert.deepEqual(paths('PBXFrameworksBuildPhase'), [])
  assert.deepEqual(paths('PBXSourcesBuildPhase', tests.buildPhases.map(id => objects[id])),
    ['Tests/UITests/LoginTests.swift'])
  for (const item of [target, tests, root]) {
    const configs = get(item.buildConfigurationList, 'XCConfigurationList')
    const settings = configs.buildConfigurations.map(ref => get(ref, 'XCBuildConfiguration'))
    assert.deepEqual(settings.map(it => it.name).sort(), ['Debug', 'Release'])
    for (const { buildSettings: values } of settings) {
      assert.doesNotMatch(JSON.stringify(values), /GL_LOCAL_TEST|WebKit|Capacitor/)
      if (item === target) {
        assert.equal(values.PRODUCT_BUNDLE_IDENTIFIER, bundle + 'ios')
        assert.equal(values.ASSETCATALOG_COMPILER_APPICON_NAME, 'AppIcon')
        assert.equal(values.GENERATE_INFOPLIST_FILE, 'NO')
        assert.equal(values.MARKETING_VERSION, '1.0.0')
        assert.equal(String(values.CURRENT_PROJECT_VERSION), '2')
        assert.equal(values.INFOPLIST_FILE, 'Resources/iOS.plist')
        assert.equal(values.GOLD_SERVICE_ORIGIN, '')
        assert.equal(values.TARGETED_DEVICE_FAMILY, '1,2')
      } else if (item === tests) {
        assert.equal(values.SKIP_INSTALL, 'YES')
        assert.equal(values.TEST_TARGET_NAME, target.name)
        assert.equal(values.PRODUCT_BUNDLE_IDENTIFIER, bundle + 'ios.uitests')
      } else {
        assert.equal(values.SDKROOT, 'iphoneos')
        assert.equal(values.IPHONEOS_DEPLOYMENT_TARGET, '15.0')
      }
    }
  }
  const scheme = readFileSync(project + 'xcshareddata/xcschemes/GoldLedgerOnline.xcscheme', 'utf8')
  const references = Array.from(scheme.matchAll(/BlueprintIdentifier="([^"]+)"/g), match => match[1])
  assert.deepEqual(references, [root.targets[0], root.targets[1], root.targets[1], root.targets[0], root.targets[0]])
  assert.match(scheme, /buildForTesting="YES" buildForRunning="NO" buildForProfiling="NO" buildForArchiving="NO"/)
  for (const platform of prepared ? ['iOS'] : ['macOS', 'iOS']) {
    const config = plist('Resources/' + platform + '.plist')
    assert.equal(config.NSAppTransportSecurity, undefined)
    if (platform === 'macOS') {
      assert.equal(config.CFBundleIdentifier, bundle + 'macos')
      assert.equal(config.GoldServiceOrigin, undefined)
    } else {
      assert.equal(config.CFBundleIdentifier, '$(PRODUCT_BUNDLE_IDENTIFIER)')
      assert.equal(config.GoldServiceOrigin, '$(GOLD_SERVICE_ORIGIN)')
      assert.ok(config.NSCameraUsageDescription)
    }
  }
  assert.equal(plist('Resources/PrivacyInfo.xcprivacy').NSPrivacyTracking, false)
  if (prepared) {
    const folder = 'Resources/Assets.xcassets/AppIcon.appiconset/'
    const contents = JSON.parse(readFileSync(folder + 'Contents.json', 'utf8'))
    assert.equal(contents.images.length, 1)
    assert.ok(existsSync(folder + contents.images[0].filename))
    console.log('通过 · 独立工程不依赖仓库外部资源')
    return
  }
  const origin = address => spawnSync(process.execPath, ['Scripts/origin.mjs'], {
    env: { PATH: process.env.PATH, GOLD_SERVICE_ORIGIN: address },
    encoding: 'utf8'
  })
  assert.equal(origin('HTTPS://Ledger.Example.org:443').stdout, 'https://ledger.example.org')
  assert.equal(origin('https://ledger.example.org:9443').stdout, 'https://ledger.example.org:9443')
  for (const suffix of ['/', '/ledger', '@other.example.org', '?q=test', '#part', ':0', ':99999']) {
    const failed = origin('https://ledger.example.org' + suffix)
    assert.equal(failed.status, 1)
    assert.equal(failed.stdout, '')
  }
  assert.equal(origin('http://ledger.example.org').status, 1)
  console.log('通过 · iOS 原生目标、共享方案、资源、独立标识及 UI 测试目标隔离')
}

try { run() } catch {
  console.error('Apple 工程校验失败，请核对源文件、资源与目标构建阶段。')
  process.exitCode = 1
}
