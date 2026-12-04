import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getModeFromSelector, parseCronExpression, type CronMode } from '../src/tool.ts';

const FORBIDDEN_AD_CLAIMS = [
  'zero ads',
  'never ads',
  'no ads',
  'ad-free',
  'ad free forever',
  'free forever',
  'never any ads',
  'ad-heavy',
  'anti-ad',
];

const BANNED_AD_HOSTS = [
  'googlesyndication.com',
  'doubleclick.net',
  'adservice.google',
  'amazon-adsystem.com',
];

function parse(expression: string, mode: CronMode | string = 'linux') {
  let result!: ReturnType<typeof parseCronExpression>;
  expect(() => {
    result = parseCronExpression(expression, mode);
  }).not.toThrow();
  return result;
}

function localInstant(utc: string): Date {
  expect(utc).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} UTC$/);
  const instant = new Date(utc.replace(' UTC', 'Z').replace(' ', 'T'));
  expect(Number.isNaN(instant.getTime())).toBe(false);
  expect(instant.toISOString().replace('T', ' ').replace('Z', ' UTC')).toBe(utc);
  return instant;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

describe('cron field count and dialect boundaries', () => {
  it('accepts a standard 5-field expression in every supported mode', () => {
    for (const mode of ['linux', 'aws', 'github'] as const) {
      const result = parse('0 12 * * 1-5', mode);
      expect(result.valid).toBe(true);
      expect(result.mode).toBe(mode);
      expect(result.fields).toHaveLength(5);
      expect(result.fields.map((field) => field.name)).toEqual([
        'Minute',
        'Hour',
        'Day of month',
        'Month',
        'Day of week',
      ]);
    }
  });

  it('rejects 4-field, 6-field, and 7-field syntax', () => {
    for (const expression of ['* * * *', '0 12 * * * *', '0 0 12 * * ?', '* * * * * * *']) {
      const result = parse(expression, 'linux');
      expect(result.valid).toBe(false);
      expect(result.nextRuns).toEqual([]);
      expect(result.errors[0]).toContain('Expected 5 fields');
    }
  });

  it('rejects AWS EventBridge 6-field expressions instead of reading them as 5-field', () => {
    const result = parse('0 12 * * ? *', 'aws');
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain('Expected 5 fields');
  });

  it('rejects a single field, a bare wildcard, and a trailing comment', () => {
    expect(parse('*').valid).toBe(false);
    expect(parse('0 12 * * 1-5 # weekdays').errors[0]).toContain('Expected 5 fields');
    expect(parse('0 12 * * 1-5; rm -rf /').valid).toBe(false);
  });
});

describe('step, range, and numeric edges', () => {
  it('accepts inclusive field bounds and leading zeroes', () => {
    const mins = parse('0,59 0,23 1,31 1,12 0,6');
    expect(mins.valid).toBe(true);
    expect(mins.fields[0].values).toEqual([0, 59]);
    expect(mins.fields[1].values).toEqual([0, 23]);
    expect(mins.fields[2].values).toEqual([1, 31]);
    expect(mins.fields[3].values).toEqual([1, 12]);
    expect(mins.fields[4].values).toEqual([0, 6]);

    const padded = parse('00 08 * * *');
    expect(padded.valid).toBe(true);
    expect(padded.fields[0].values).toEqual([0]);
    expect(padded.fields[1].values).toEqual([8]);
    expect(parse('24 * * * *').fields[0].values).toEqual([24]);
  });

  it('expands star, step, range, and list forms', () => {
    expect(parse('*/1 * * * *').fields[0].values).toHaveLength(60);
    expect(parse('*/15 * * * *').fields[0].values).toEqual([0, 15, 30, 45]);
    expect(parse('0-59/59 * * * *').fields[0].values).toEqual([0, 59]);
    expect(parse('1-10/2 * * * *').fields[0].values).toEqual([1, 3, 5, 7, 9]);
    expect(parse('0 9-17/2 * * *').fields[1].values).toEqual([9, 11, 13, 15, 17]);
    expect(parse('1,15,30,30 * * * *').fields[0].values).toEqual([1, 15, 30]);
    expect(parse('*,5 * * * *').fields[0].values).toHaveLength(60);
  });

  it('treats N/step as start-at-N through the end of the field', () => {
    expect(parse('5/15 * * * *').fields[0].values).toEqual([5, 20, 35, 50]);
    expect(parse('0/20 * * * *').fields[0].values).toEqual([0, 20, 40]);
    expect(parse('* 23/2 * * *').fields[1].values).toEqual([23]);
  });

  it('rejects inverted ranges, extra dashes, extra slashes, and zero steps', () => {
    for (const expression of ['10-1 * * * *', '1-2-3 * * * *', '*/2/3 * * * *', '1/2/3 * * * *', '*/0 * * * *', '1-5/0 * * * *', '1-5/-1 * * * *', '*/ * * * *', '/2 * * * *', '1,,2 * * * *', '0, * * * *']) {
      const result = parse(expression);
      expect(result.valid, expression).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  it('rejects values outside each field instead of clamping them', () => {
    expect(parse('60 * * * *').errors.some((error) => error.includes('Minute'))).toBe(true);
    expect(parse('* 24 * * *').errors.some((error) => error.includes('Hour'))).toBe(true);
    expect(parse('* * 0 * *').valid).toBe(false);
    expect(parse('* * 32 * *').valid).toBe(false);
    expect(parse('* * * 0 *').valid).toBe(false);
    expect(parse('* * * 13 *').valid).toBe(false);
    expect(parse('0-60 * * * *').valid).toBe(false);
    expect(parse('1,60 * * * *').valid).toBe(false);
    expect(parse('* * * * 8').valid).toBe(false);
  });

  it('accepts day-of-week 7 as Sunday on linux and github, and as itself on AWS', () => {
    expect(parse('0 0 * * 7', 'linux').fields[4].values).toEqual([0]);
    expect(parse('0 0 * * 7', 'github').fields[4].values).toEqual([0]);
    expect(parse('0 0 * * 0,7', 'linux').fields[4].values).toEqual([0]);
    expect(parse('0 0 * * 5-7', 'linux').fields[4].values).toEqual([0, 5, 6]);
    expect(parse('0 0 * * 0-7', 'linux').fields[4].values).toEqual([0, 1, 2, 3, 4, 5, 6]);

    const awsSunday = parse('0 0 * * 7', 'aws');
    expect(awsSunday.valid).toBe(true);
    expect(awsSunday.fields[4].values).toEqual([7]);
    expect(parse('0 0 * * 1-7', 'aws').fields[4].values).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(parse('0 0 * * 0', 'aws').valid).toBe(false);
    expect(parse('0 0 * * 0-7', 'aws').valid).toBe(false);
  });
});

describe('named months and weekdays', () => {
  it('accepts month names and abbreviations with lists, ranges, and any case', () => {
    expect(parse('0 0 1 JAN *').fields[3].values).toEqual([1]);
    expect(parse('0 0 1 January *').fields[3].values).toEqual([1]);
    expect(parse('0 0 1 jan *').fields[3].values).toEqual([1]);
    expect(parse('0 0 1 JAN-MAR *').fields[3].values).toEqual([1, 2, 3]);
    expect(parse('0 0 * jan,jun,dec *').fields[3].values).toEqual([1, 6, 12]);
    expect(parse('0 0 29 FEB *').valid).toBe(true);
  });

  it('accepts weekday names and maps Sunday for linux and AWS', () => {
    expect(parse('0 9 * * MON-FRI').fields[4].values).toEqual([1, 2, 3, 4, 5]);
    expect(parse('0 9 * * mon-fri').fields[4].values).toEqual([1, 2, 3, 4, 5]);
    expect(parse('0 9 * * Monday-Friday').fields[4].values).toEqual([1, 2, 3, 4, 5]);
    expect(parse('0 9 * * MON,WED,FRI').fields[4].values).toEqual([1, 3, 5]);
    expect(parse('0 0 * * SUN', 'linux').fields[4].values).toEqual([0]);
    expect(parse('0 0 * * Sunday', 'github').fields[4].values).toEqual([0]);
    expect(parse('0 0 * * SUN', 'aws').fields[4].values).toEqual([7]);
    expect(parse('0 0 * * SUN-SAT').fields[4].values).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('rejects unknown names, truncated names, and names in numeric fields', () => {
    for (const expression of ['0 0 1 JANU *', '0 0 1 SEPT *', '0 9 * * FUN', '0 9 * * FUNDAY', 'JAN * * * *', '0 MON * * *', '0 9 * * FRI-MON']) {
      expect(parse(expression).valid, expression).toBe(false);
    }
  });
});

describe('malformed input, unicode, and hostile tokens', () => {
  it('rejects prefix numbers, signs, hex, and scientific notation', () => {
    for (const expression of ['1e2 * * * *', '0x10 * * * *', '+5 * * * *', '60abc * * * *', '0b1 * * * *', '0o10 * * * *']) {
      const result = parse(expression);
      expect(result.valid, expression).toBe(false);
      expect(result.fields[0]?.values ?? []).not.toContain(0);
      expect(result.fields[0]?.values ?? []).not.toContain(1);
      expect(result.fields[0]?.values ?? []).not.toContain(2);
    }
  });

  it('rejects quartz tokens and does not evaluate expressions', () => {
    expect(parse('0 12 ? * *').valid).toBe(false);
    expect(parse('0 12 * * ?').valid).toBe(false);
    expect(parse('0 0 L * *').valid).toBe(false);
    expect(parse('0 0 15W * *').valid).toBe(false);
    expect(parse('0 0 * * 5#3').valid).toBe(false);

    const arithmetic = parse('1+1 * * * *');
    expect(arithmetic.valid).toBe(false);
    expect(arithmetic.fields[0].values).not.toContain(2);

    const template = parse('${7*7} * * * *');
    expect(template.valid).toBe(false);
    expect(template.fields[0].values).not.toContain(49);
  });

  it('keeps markup, prototype keys, and control characters as rejected data', () => {
    const markup = '<script>alert(1)</script> * * * *';
    const script = parse(markup);
    expect(script.valid).toBe(false);
    expect(script.expression).toBe(markup);

    const breakout = parse('"></textarea><img src=x onerror=alert(1)> * * * *');
    expect(breakout.valid).toBe(false);

    expect(parse('__proto__ * * * *').valid).toBe(false);
    expect(parse('constructor * * * *').valid).toBe(false);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();

    expect(parse('0\u0000 12 * * *').valid).toBe(false);
    expect(parse('0\u200B 12 * * *').valid).toBe(false);
    expect(parse('0\u202E 12 * * *').valid).toBe(false);
  });

  it('rejects unicode lookalikes and accepts unicode whitespace as separators', () => {
    expect(parse('\uFF10 \uFF11\uFF12 * * *').valid).toBe(false);
    expect(parse('0 0 1 \uFF2A\uFF21\uFF2E *').valid).toBe(false);
    expect(parse('0 0 * * \u041CON').valid).toBe(false);
    expect(parse('0 0 1 JA\u0301N *').valid).toBe(false);
    expect(parse('😀').valid).toBe(false);

    const spaced = parse('0\u00A012\u00A0*\u00A0*\u00A01-5');
    expect(spaced.valid).toBe(true);
    expect(spaced.fields[1].values).toEqual([12]);
    expect(parse('  0   12\t*\t*\t1-5\r\n').valid).toBe(true);
  });

  it('rejects empty input, unknown modes, and non-strings without throwing', () => {
    expect(parse('').errors).toEqual(['Empty expression']);
    expect(parse('   ').errors).toEqual(['Empty expression']);
    expect(parse('\n\t  ').errors).toEqual(['Empty expression']);

    const quartz = parse('0 12 * * 1-5', 'quartz');
    expect(quartz.valid).toBe(false);
    expect(quartz.errors).toEqual(['Unknown cron mode']);

    expect(parseCronExpression(null as unknown as string).errors).toEqual(['Expression must be a string']);
    expect(parseCronExpression(undefined as unknown as string).errors).toEqual(['Expression must be a string']);
    expect(parseCronExpression(5 as unknown as string).valid).toBe(false);
  });

  it('rejects oversized and unbounded ranges quickly', () => {
    const samples = [
      '9007199254740991-9007199254740993/1 * * * *',
      '-1000000000-1000000000/1 * * * *',
      `0-${'9'.repeat(80)}/1 * * * *`,
      `${'9'.repeat(80)} * * * *`,
      `${'1,'.repeat(400)}* * * *`,
      '0 0 31 2 *',
    ];
    const started = Date.now();
    for (const sample of samples) {
      const result = parse(sample);
      expect(result.valid, sample).toBe(false);
      expect(result.nextRuns).toEqual([]);
    }
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('maps unknown selector values to linux', () => {
    expect(getModeFromSelector('AWS')).toBe('linux');
    expect(getModeFromSelector('Linux')).toBe('linux');
    expect(getModeFromSelector('github\naws')).toBe('linux');
    expect(getModeFromSelector('<script>')).toBe('linux');
    expect(getModeFromSelector('')).toBe('linux');
  });
});

describe('calendar dates that cannot occur', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects February 30, February 31, and the 31st of 30-day months', () => {
    for (const expression of ['0 0 31 2 *', '0 0 31 FEB *', '0 0 30 2 *', '0 0 30 February *', '0 0 31 APR *', '0 0 31 April *', '0 0 31 JUN *', '0 0 31 JUN,SEP,NOV *']) {
      const result = parse(expression);
      expect(result.valid, expression).toBe(false);
      expect(result.nextRuns, expression).toEqual([]);
      expect(result.errors.join(' ')).toContain('Day of month cannot occur');
    }
  });

  it('schedules February 29 only on real leap days', () => {
    const result = parse('0 0 29 2 *');
    expect(result.valid).toBe(true);
    expect(result.nextRuns.length).toBeGreaterThan(0);
    for (const run of result.nextRuns) {
      const instant = localInstant(run.utc);
      expect(instant.getMonth()).toBe(1);
      expect(instant.getDate()).toBe(29);
      expect(instant.getHours()).toBe(0);
      expect(instant.getMinutes()).toBe(0);
      expect(isLeapYear(instant.getFullYear())).toBe(true);
    }
  });

  it('keeps February 29 when 30 is also listed, and never emits February 30', () => {
    const result = parse('0 0 29,30 FEB *');
    expect(result.valid).toBe(true);
    expect(result.nextRuns.length).toBeGreaterThan(0);
    for (const run of result.nextRuns) {
      const instant = localInstant(run.utc);
      expect(instant.getMonth()).toBe(1);
      expect(instant.getDate()).toBe(29);
    }
  });

  it('runs day 31 only in months that have 31 days', () => {
    const result = parse('0 0 31 * *');
    expect(result.valid).toBe(true);
    expect(result.nextRuns).toHaveLength(10);
    for (const run of result.nextRuns) {
      const instant = localInstant(run.utc);
      expect([1, 3, 5, 7, 8, 10, 12]).toContain(instant.getMonth() + 1);
      expect(instant.getDate()).toBe(31);
      expect(instant.getHours()).toBe(0);
    }
  });

  it('allows February 31 with a weekday because cron ORs day-of-month and day-of-week', () => {
    const result = parse('0 0 31 2 MON');
    expect(result.valid).toBe(true);
    expect(result.nextRuns.length).toBeGreaterThan(0);
    for (const run of result.nextRuns) {
      const instant = localInstant(run.utc);
      expect(instant.getMonth()).toBe(1);
      expect(instant.getDay()).toBe(1);
      expect(instant.getDate()).not.toBe(31);
      expect(instant.getHours()).toBe(0);
    }
  });

  it('uses March for day 31 when February and March are both selected', () => {
    const result = parse('0 0 31 2,3 *');
    expect(result.valid).toBe(true);
    const first = localInstant(result.nextRuns[0].utc);
    expect(first.getFullYear()).toBe(2026);
    expect(first.getMonth()).toBe(2);
    expect(first.getDate()).toBe(31);
    for (const run of result.nextRuns) {
      const instant = localInstant(run.utc);
      expect(instant.getMonth()).toBe(2);
      expect(instant.getDate()).toBe(31);
    }
  });
});

describe('static WCAG and SEO metadata', () => {
  const html = readFileSync(resolve(__dirname, '../index.html'), 'utf-8');
  const lowered = html.toLowerCase();

  it('sets language, charset, viewport, title, and description', () => {
    expect(html).toMatch(/<html[^>]*\slang="en"/);
    expect(html).toContain('<meta charset="UTF-8"');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1.0"');

    const title = html.match(/<title>([^<]+)<\/title>/);
    expect(title?.[1].trim().length).toBeGreaterThan(10);
    expect(html.match(/<title>/g)).toHaveLength(1);

    const description = html.match(/<meta name="description" content="([^"]+)"/);
    expect(description?.[1].trim().length).toBeGreaterThan(40);
  });

  it('publishes canonical, robots, and Open Graph metadata', () => {
    expect(html).toContain('<link rel="canonical" href="https://cronexplainer.othrys.be/"');
    expect(html).toContain('<meta name="robots" content="index, follow"');
    expect(html).toContain('<meta property="og:title"');
    expect(html).toContain('<meta property="og:description"');
    expect(html).toContain('<meta property="og:url" content="https://cronexplainer.othrys.be/"');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image"');
  });

  it('has one h1, a skip link, a main landmark, and named controls', () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('href="#main-content"');
    expect(html).toContain('id="main-content"');
    expect(html).toContain('role="main"');
    expect(html).toContain('aria-label="Primary input"');
    expect(html).toContain('aria-label="Open settings and accessibility preferences"');
    expect(html).toContain('aria-label="Open about dialog"');
    expect(html).toContain('aria-label="Toggle dark/light theme"');
    expect(html).toContain('<script type="application/ld+json">');
  });

  it('parses both JSON-LD blocks', () => {
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(() => JSON.parse(block[1])).not.toThrow();
    }
    expect(html).toContain('"@type": "WebApplication"');
  });

  it('does not promise forbidden ad claims or load ad hosts (Rule 9)', () => {
    const hits = FORBIDDEN_AD_CLAIMS.filter((claim) => lowered.includes(claim));
    expect(hits).toEqual([]);
    for (const host of BANNED_AD_HOSTS) {
      expect(lowered).not.toContain(host);
    }
  });

  it('uses noopener on new-tab links', () => {
    const blankLinks = [...html.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)];
    expect(blankLinks.length).toBeGreaterThan(0);
    for (const link of blankLinks) {
      expect(link[0]).toContain('noopener');
    }
  });
});
