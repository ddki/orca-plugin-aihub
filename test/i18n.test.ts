import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { hasPanelKey, resolvePanelLocale, setPanelLanguagePreference, t as panelT } from '../panel/i18n.js'
import { hasUiTextKey, resolveUiLocale, systemUiLocale, uiText } from '../src/shared/ui-i18n'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.ts') || full.endsWith('.tsx')) out.push(full)
  }
  return out
}

test('panel locale defaults to the computer/Orca language and can be overridden', () => {
  assert.equal(resolvePanelLocale('auto', 'zh-CN', 'en-US'), 'zh')
  assert.equal(resolvePanelLocale('auto', 'en-US', 'zh-CN'), 'en')
  assert.equal(resolvePanelLocale('auto', 'zh-Hans', 'en-US'), 'zh')
  assert.equal(resolvePanelLocale('auto', 'ja-JP', 'ja-JP'), 'en')
  assert.equal(resolvePanelLocale('en', 'zh-CN', 'zh-CN'), 'en')
  assert.equal(resolvePanelLocale('zh', 'en-US', 'en-US'), 'zh')
  try {
    setPanelLanguagePreference('zh')
    assert.equal(panelT('tabs.overview'), '概览')
    assert.equal(panelT('hero.online', { online: 1, total: 2 }), '1/2 在线')
    setPanelLanguagePreference('en')
    assert.equal(panelT('tabs.overview'), 'Overview')
    assert.equal(panelT('hero.online', { online: 1, total: 2 }), '1/2 online')
  } finally {
    setPanelLanguagePreference('auto')
  }
})

test('every HTML panel translation key exists', () => {
  const source = readFileSync(path.join(root, 'panel', 'panel.js'), 'utf8')
  const keys = new Set<string>()
  for (const match of source.matchAll(/\bt\('([^']+)'/g)) keys.add(match[1])
  for (const key of [
    'enabled', 'lanEnabled', 'lanPort', 'bindAddress', 'fixedPort', 'serverName', 'pairingPolicy',
    'relayUrl', 'publicRelayFallback', 'tunnelProvider', 'cloudflaredPath', 'frpcPath', 'frpcConfig',
    'notifications', 'remoteApprovals', 'maxUploadMb'
  ]) {
    keys.add(`setting.${key}.label`)
    keys.add(`setting.${key}.help`)
  }
  for (const id of [
    'e2ee', 'lan', 'relay', 'tunnel', 'sessions', 'workspaces', 'files', 'git', 'plugins',
    'automations', 'models', 'approvals', 'voice', 'official-app', 'remote-computer', 'push'
  ]) {
    keys.add(`feature.${id}.title`)
  }
  try {
    for (const key of keys) {
      assert.equal(hasPanelKey(key, 'en'), true, `missing English panel key ${key}`)
      assert.equal(hasPanelKey(key, 'zh'), true, `missing Chinese panel key ${key}`)
    }
  } finally {
    setPanelLanguagePreference('auto')
  }
})

test('mobile web client dictionary covers every source key in both languages', async () => {
  const globals = globalThis as unknown as { document?: { documentElement: { lang: string } } }
  globals.document = { documentElement: { lang: '' } }
  const mobile = await import('../mobile/i18n.js')
  const source = readFileSync(path.join(root, 'mobile', 'app.js'), 'utf8')
  const keys = new Set<string>()
  for (const match of source.matchAll(/(?:\bt|hasKey)\(\s*['"`]([a-zA-Z0-9_.-]+)['"`]/g)) keys.add(match[1])
  for (const id of [
    'e2ee', 'lan', 'relay', 'tunnel', 'sessions', 'workspaces', 'files', 'git', 'plugins',
    'automations', 'models', 'approvals', 'voice', 'official-app', 'remote-computer', 'push'
  ]) {
    keys.add(`feature.${id}.title`)
    keys.add(`feature.${id}.description`)
  }
  for (const id of ['server', 'e2ee', 'storage', 'inbox', 'cli', 'host-api', 'relay', 'tunnel']) {
    keys.add(`diag.${id}.title`)
  }
  for (let i = 1; i <= 13; i += 1) keys.add(`about.feature.${i}`)
  for (const id of ['every-15m', 'hourly', 'daily-9', 'weekdays-9', 'weekly-mon']) keys.add(`schedule.preset.${id}`)

  for (const lang of ['en', 'zh'] as const) {
    mobile.setLanguage(lang)
    for (const key of keys) {
      assert.equal(mobile.hasLanguageKey(lang, key), true, `missing ${lang} mobile key ${key}`)
      assert.notEqual(mobile.t(key), key, `missing ${lang} mobile translation ${key}`)
    }
  }
  mobile.setLanguage('zh')
  assert.equal(mobile.t('settings.languageAuto'), '自动')
  assert.equal(mobile.t('error.revoked'), '这台手机已在电脑上被解绑，请重新扫描配对二维码。')
  mobile.setLanguage('en')
  assert.equal(mobile.t('settings.languageAuto'), 'Auto')
  assert.equal(mobile.t('settings.languageHint'), "Default follows this device's language.")
})

test('native UI dictionary covers every worker/server key used in source', () => {
  const keys = new Set<string>()
  const files = [
    path.join(root, 'src', 'worker.ts'),
    ...walk(path.join(root, 'src', 'server')),
    path.join(root, 'src', 'panel-status.tsx')
  ]
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/uiText\([^,]+,\s*'([^']+)'/g)) keys.add(match[1])
    for (const match of source.matchAll(/\btxt\('([^']+)'/g)) keys.add(match[1])
  }
  assert.ok(keys.size > 40)
  for (const key of keys) {
    assert.equal(hasUiTextKey('en', key), true, `missing English native key ${key}`)
    assert.equal(hasUiTextKey('zh', key), true, `missing Chinese native key ${key}`)
    assert.notEqual(uiText('en', key as never), '')
    assert.notEqual(uiText('zh', key as never), '')
  }
  assert.equal(resolveUiLocale('zh-CN'), 'zh')
  assert.equal(resolveUiLocale('en-GB'), 'en')
  assert.equal(resolveUiLocale(undefined), 'en')
  assert.ok(['zh', 'en'].includes(systemUiLocale()))
})
