import { describe, expect, it } from 'vitest';
import { redactForAi, redactUrl } from '../../packages/core/src/redact';

describe('local enterprise AI redaction', () => {
  it('strips hostnames, (W(n)), CompanyID and record params from URLs while keeping path and ScreenId', () => {
    expect(redactUrl('https://acme-prod.example/(W(12))/Main?CompanyID=Live&ScreenId=SO301000&OrderNbr=SO004417')).toBe('https://[HOST]/Main?ScreenId=SO301000');
    expect(redactUrl('https://acme-prod.example/GenericInquiry/GenericInquiry.aspx?dac=PX.Objects.SO.SOOrder')).toBe('https://[HOST]/GenericInquiry/GenericInquiry.aspx');
  });

  it('masks opt-in field values, emails, GUIDs, IPs, URLs and quoted literals while preserving technical metadata', () => {
    const sample = [
      'Acumatica field context',
      'Screen ID: SO301000 [framework:modern]',
      'DAC: PX.Objects.SO.SOOrder [framework:modern]',
      'DAC source data: https://acme-prod.example/GenericInquiry/GenericInquiry.aspx?dac=PX.Objects.SO.SOOrder [derived:verified-dac]',
      'Value: Acme Holdings LLC (billing@acme.example) [opt-in]',
      "Result: FAIL: SqlException for 'Acme Holdings LLC' (billing@acme.example) on 12345678-1234-4123-8123-123456789abc from 10.20.30.40 where OrderType = 'SO'",
      'at PX.Objects.SO.SOOrderEntry.Persist()'
    ].join('\n');

    const res = redactForAi(sample);
    expect(res.total).toBeGreaterThanOrEqual(6);
    expect(res.note).toMatch(/^\[Redacted locally for AI:/);
    expect(res.text).not.toMatch(/acme-prod|Acme Holdings|billing@acme|12345678-1234|10\.20\.30\.40/);
    expect(res.text).toContain('Value: [REDACTED] [redacted:for-ai]');
    expect(res.text).toContain('DAC: PX.Objects.SO.SOOrder');
    expect(res.text).toContain("OrderType = 'SO'");
    expect(res.text).toContain("'<STR>'");
    expect(res.text).toContain('USER_1');
    expect(res.text).toContain('GUID_1');
    expect(res.text).toContain('[IP]');
    expect(res.text).toContain('at PX.Objects.SO.SOOrderEntry.Persist()');
  });

  it('leaves clean technical text with no sensitive patterns untouched and emits no note', () => {
    const clean = '## SO301000 · Sales Orders\nResult: FAIL: SqlException\n\nat PX.Objects.SO.SOOrderEntry.Persist()';
    const res = redactForAi(clean);
    expect(res.total).toBe(0);
    expect(res.note).toBe('');
    expect(res.text).toBe(clean);
  });
});
