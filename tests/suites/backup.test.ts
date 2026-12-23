import { describe, it, assert, assertEqual } from '../harness.ts';
import { applyBackup, BACKUP_SCHEMA_VERSION, exportBackupJson, parseBackupJson } from '../../src/common/core/backup.ts';
import { clearAll, read, write } from '../../src/common/core/storage.ts';
import { registerToggles, resetRegistry } from '../../src/common/core/settings.ts';

describe('common/core/backup —— 全量脱敏备份与恢复', () => {
  it('导出内容包含常规配置且严禁泄露密钥、令牌、参考资料与不可逆开关', () => {
    clearAll();
    resetRegistry();
    registerToggles('demo', 'Demo', [
      { id: 'safe-opt', label: '安全开关', risk: 'safe', default: true },
      { id: 'danger-opt', label: '不可逆开关', risk: 'irreversible', default: false },
    ]);

    write('ui:display:theme', 'dark');
    write('ui:display:accent', 'szu');
    write('ui:notify:enabled', true);
    write('toggle:demo:safe-opt', false);
    write('toggle:demo:danger-opt', true);
    write('value:demo:interval', '1200');
    write('value:uooc:ai-api-key', 'sk-should-never-export');
    write('uooc:ai-secret:p1', { origin: 'https://api.example.com', value: 'sk-secret-123' });
    write('uooc:reference-text:1001', { text: '机密课程资料', expiresAt: Date.now() + 100000 });
    write('uooc:ai-profiles', [
      {
        id: 'p1',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1?token=leak#frag',
        model: 'deepseek-flash',
        timeoutMs: 60000,
        concurrency: 2,
        responseFormat: 'text',
        vision: true,
        deepSeek: {
          thinking: 'low',
          search: true,
          context: '绝不导出',
          referenceFile: { id: 'file-1', name: 'a.pdf' },
        },
      },
    ]);
    write('uooc:ai-active-profile', 'p1');
    write('custom:courses', [
      { id: 'c1', name: '线性代数', teacher: '张老师', place: '1-16周星期一1-2节L1-101', color: '#e8f2fd', enabled: true },
    ]);

    const json = exportBackupJson();
    assert(!json.includes('sk-should-never-export'), '不得包含旧版 API Key');
    assert(!json.includes('sk-secret-123'), '不得包含独立密钥');
    assert(!json.includes('机密课程资料'), '不得包含课程参考文字');
    assert(!json.includes('绝不导出'), '不得包含方案级 context');
    assert(!json.includes('file-1'), '不得包含参考文件 ID');
    assert(!json.includes('token=leak'), '不得包含 URL query 参数');
    assert(!json.includes('danger-opt'), '不得导出不可逆开关');

    const parsed = parseBackupJson(json);
    assert(parsed.ok, '自身导出的 JSON 应能通过校验');
    if (!parsed.ok) return;
    assertEqual(parsed.data.version, BACKUP_SCHEMA_VERSION);
    assertEqual(parsed.data.display['ui:display:accent'], 'szu');
    assertEqual(parsed.data.toggles['toggle:demo:safe-opt'], false);
    assertEqual(parsed.data.customCourses.length, 1);
    assertEqual(parsed.data.aiProfiles.length, 1);
    assertEqual(parsed.data.aiProfiles[0]!['baseUrl'], 'https://api.deepseek.com/v1');
  });

  it('拒绝畸形 JSON、不支持版本与原型污染键', () => {
    assertEqual(parseBackupJson('').ok, false);
    assertEqual(parseBackupJson('{bad').ok, false);
    assertEqual(parseBackupJson('[]').ok, false);
    assertEqual(parseBackupJson('{"version": 999}').ok, false);
    assertEqual(parseBackupJson('{"version": 1, "__proto__": {"polluted": true}}').ok, false);
    assertEqual(parseBackupJson('{"version": 1, "display": {"constructor": "x"}}').ok, false);
  });

  it('导入时强制跳过不可逆开关且保留本机已有密钥', () => {
    clearAll();
    resetRegistry();
    registerToggles('demo', 'Demo', [
      { id: 'safe-opt', label: '安全开关', risk: 'safe', default: true },
      { id: 'danger-opt', label: '不可逆开关', risk: 'irreversible', default: false },
    ]);
    write('uooc:ai-secret:p1', { origin: 'https://api.example.com', value: 'local-kept-secret' });

    const parsed = parseBackupJson(JSON.stringify({
      version: 1,
      display: { 'ui:display:theme': 'dark' },
      toggles: { 'toggle:demo:safe-opt': false, 'toggle:demo:danger-opt': true },
      values: { 'value:demo:note': 'hello', 'value:uooc:ai-api-key': 'evil' },
      customCourses: [
        { id: 'c2', name: '高等数学', teacher: '', place: '1-16周星期二3-4节H1-202', color: '#fdf0e8', enabled: true },
      ],
      aiProfiles: [
        { id: 'p1', name: 'Test', baseUrl: 'https://api.example.com/v1', model: 'm1', timeoutMs: 30000, concurrency: 1, responseFormat: 'text', vision: false },
      ],
      aiActiveProfile: 'p1',
    }));
    assert(parsed.ok, '合法备份应解析成功');
    if (!parsed.ok) return;

    const result = applyBackup(parsed.data);
    assertEqual(result.displayCount, 1);
    assertEqual(result.toggleCount, 1);
    assertEqual(result.skippedIrreversible, 1);
    assertEqual(result.valueCount, 1);
    assertEqual(result.customCourseCount, 1);
    assertEqual(result.aiProfileCount, 1);
    assertEqual(read('toggle:demo:danger-opt', null), null, '不可逆开关不得被备份导入写入');
    assertEqual(read('toggle:demo:safe-opt', null), false);
    assertEqual((read<{ value: string } | null>('uooc:ai-secret:p1', null))?.value, 'local-kept-secret', '本机密钥不得被覆盖');
    assertEqual(read('value:uooc:ai-api-key', null), null, '密钥类 value 键不得被导入');
  });
});
