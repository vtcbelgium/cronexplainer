// src/tool.ts

export type CronMode = 'linux' | 'aws' | 'github';

export interface ParsedCronField {
  name: string;
  raw: string;
  description: string;
  values: number[];
  valid: boolean;
  error?: string;
}

export interface CronParseResult {
  mode: CronMode;
  expression: string;
  fields: ParsedCronField[];
  explanation: string;
  nextRuns: { local: string; utc: string }[];
  valid: boolean;
  errors: string[];
}

const FIELD_DEFINITIONS: Record<CronMode, { name: string; min: number; max: number; hasSeconds: boolean }[]> = {
  linux: [
    { name: 'Minute', min: 0, max: 59, hasSeconds: false },
    { name: 'Hour', min: 0, max: 23, hasSeconds: false },
    { name: 'Day of month', min: 1, max: 31, hasSeconds: false },
    { name: 'Month', min: 1, max: 12, hasSeconds: false },
    { name: 'Day of week', min: 0, max: 6, hasSeconds: false },
  ],
  aws: [
    { name: 'Minute', min: 0, max: 59, hasSeconds: false },
    { name: 'Hour', min: 0, max: 23, hasSeconds: false },
    { name: 'Day of month', min: 1, max: 31, hasSeconds: false },
    { name: 'Month', min: 1, max: 12, hasSeconds: false },
    { name: 'Day of week', min: 1, max: 7, hasSeconds: false },
  ],
  github: [
    { name: 'Minute', min: 0, max: 59, hasSeconds: false },
    { name: 'Hour', min: 0, max: 23, hasSeconds: false },
    { name: 'Day of month', min: 1, max: 31, hasSeconds: false },
    { name: 'Month', min: 1, max: 12, hasSeconds: false },
    { name: 'Day of week', min: 0, max: 6, hasSeconds: false },
  ],
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const DAY_NAMES = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
];

const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_ABBR = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const THIRTY_DAY_MONTHS = new Set([4, 6, 9, 11]);
const MAX_EXPRESSION_LENGTH = 512;

function displayToken(token: string): string {
  return token.length <= 48 ? token : `${token.slice(0, 45)}...`;
}

function parseStrictInt(token: string): number | null {
  if (!/^\d{1,4}$/.test(token)) return null;
  const value = Number(token);
  return Number.isInteger(value) ? value : null;
}

function namedFieldValue(token: string, fieldName: string, mode: CronMode): number | null {
  if (!/^[A-Za-z]{3,9}$/.test(token)) return null;
  const lower = token.toLowerCase();
  if (fieldName === 'Month') {
    const full = MONTH_NAMES.findIndex((month) => month.toLowerCase() === lower);
    if (full >= 0) return full + 1;
    const index = MONTH_ABBR.indexOf(lower);
    return index >= 0 ? index + 1 : null;
  }
  if (fieldName === 'Day of week') {
    const full = DAY_NAMES.findIndex((day) => day.toLowerCase() === lower);
    const index = full >= 0 ? full : DAY_ABBR.indexOf(lower);
    if (index < 0) return null;
    if (mode === 'aws') return index === 0 ? 7 : index;
    return index;
  }
  return null;
}

function parseToken(token: string, fieldName: string, mode: CronMode): number | null {
  const numeric = parseStrictInt(token);
  if (numeric !== null) return numeric;
  return namedFieldValue(token, fieldName, mode);
}

function canonicalize(value: number, fieldName: string, mode: CronMode, min: number, max: number): number | null {
  if (!Number.isInteger(value)) return null;
  if (fieldName === 'Day of week' && mode !== 'aws' && value === 7) return 0;
  if (value < min || value > max) return null;
  return value;
}

function monthCanContainDay(month: number, day: number): boolean {
  if (day < 1 || day > 31 || month < 1 || month > 12) return false;
  if (month === 2) return day <= 29;
  if (THIRTY_DAY_MONTHS.has(month)) return day <= 30;
  return true;
}

function impossibleDateError(fields: ParsedCronField[]): string | null {
  const dom = fields[2];
  const month = fields[3];
  const dow = fields[4];
  if (!dom || !month || !dow) return null;
  if (dom.raw === '*' || dow.raw !== '*') return null;
  if (dom.values.length === 0 || month.values.length === 0) return null;
  const possible = month.values.some((monthNumber) =>
    dom.values.some((day) => monthCanContainDay(monthNumber, day)),
  );
  if (possible) return null;
  return 'Day of month cannot occur in the selected month(s)';
}

function parseField(raw: string, min: number, max: number, name: string, mode: CronMode): ParsedCronField {
  const result: ParsedCronField = {
    name,
    raw,
    description: '',
    values: [],
    valid: true,
  };

  const parts = raw.split(',');
  const allValues = new Set<number>();
  let hasError = false;
  let errorMsg = '';

  for (const part of parts) {
    if (part === '') {
      hasError = true;
      errorMsg = 'Invalid value: (empty)';
      break;
    }

    const slashParts = part.split('/');
    if (slashParts.length > 2) {
      hasError = true;
      errorMsg = `Invalid step expression: ${displayToken(part)}`;
      break;
    }

    const hasStep = slashParts.length === 2;
    const range = slashParts[0];
    let step = 1;
    if (hasStep) {
      const stepStr = slashParts[1];
      if (!/^\d{1,4}$/.test(stepStr)) {
        hasError = true;
        errorMsg = `Invalid step value: ${displayToken(stepStr)}`;
        break;
      }
      step = Number(stepStr);
      if (!Number.isInteger(step) || step <= 0) {
        hasError = true;
        errorMsg = `Invalid step value: ${displayToken(stepStr)}`;
        break;
      }
    }

    let rangeMin = min;
    let rangeMax = max;
    if (range === '*') {
      rangeMin = min;
      rangeMax = max;
    } else if (range.includes('-')) {
      const pieces = range.split('-');
      if (pieces.length !== 2 || pieces[0] === '' || pieces[1] === '') {
        hasError = true;
        errorMsg = `Invalid range: ${displayToken(range)}`;
        break;
      }
      const start = parseToken(pieces[0], name, mode);
      const end = parseToken(pieces[1], name, mode);
      if (start === null || end === null) {
        hasError = true;
        errorMsg = `Invalid range: ${displayToken(range)}`;
        break;
      }
      if (start > end) {
        hasError = true;
        errorMsg = `Invalid range: ${displayToken(range)}`;
        break;
      }
      rangeMin = start;
      rangeMax = end;
    } else {
      const value = parseToken(range, name, mode);
      if (value === null) {
        hasError = true;
        errorMsg = `Invalid value: ${displayToken(range)}`;
        break;
      }
      rangeMin = value;
      rangeMax = hasStep ? max : value;
    }

    if (rangeMin > rangeMax) {
      hasError = true;
      errorMsg = `Invalid range: ${displayToken(range)}`;
      break;
    }

    const capacity = max - min + 4;
    let steps = 0;
    for (let value = rangeMin; value <= rangeMax; value += step) {
      steps += 1;
      if (steps > capacity) {
        hasError = true;
        errorMsg = `Invalid range: ${displayToken(part)}`;
        break;
      }
      const stored = canonicalize(value, name, mode, min, max);
      if (stored === null) {
        hasError = true;
        errorMsg = `Value out of range ${min}-${max}: ${displayToken(part)}`;
        break;
      }
      allValues.add(stored);
    }
    if (hasError) break;
  }

  if (hasError) {
    result.valid = false;
    result.error = errorMsg;
    result.description = `Invalid: ${errorMsg}`;
    result.values = [];
    return result;
  }

  result.values = Array.from(allValues).sort((a, b) => a - b);

  if (result.values.length === 0) {
    result.valid = false;
    result.error = 'No valid values in range';
    result.description = 'No valid values';
    return result;
  }

  if (result.values.length === max - min + 1) {
    result.description = 'every value';
  } else if (result.values.length === 1) {
    result.description = `value ${result.values[0]}`;
  } else {
    const diffs = result.values.slice(1).map((v, i) => v - result.values[i]);
    const allSameStep = diffs.every(d => d === diffs[0]);
    if (allSameStep && diffs[0] > 1) {
      result.description = `every ${diffs[0]} value(s) from ${result.values[0]} to ${result.values[result.values.length - 1]}`;
    } else {
      result.description = `values: ${result.values.join(', ')}`;
    }
  }

  return result;
}

function knownMode(mode: string): CronMode | null {
  if (mode === 'linux' || mode === 'aws' || mode === 'github') return mode;
  return null;
}

export function parseCronExpression(expression: string, mode: CronMode | string = 'linux'): CronParseResult {
  const resolvedMode = knownMode(mode);
  if (typeof expression !== 'string') {
    return {
      mode: resolvedMode ?? 'linux',
      expression: '',
      fields: [],
      explanation: 'Invalid cron expression: Expression must be a string',
      nextRuns: [],
      valid: false,
      errors: ['Expression must be a string'],
    };
  }

  const trimmed = expression.trim();
  const errors: string[] = [];

  if (!resolvedMode) {
    return {
      mode: 'linux',
      expression: trimmed,
      fields: [],
      explanation: 'Invalid cron expression: Unknown cron mode',
      nextRuns: [],
      valid: false,
      errors: ['Unknown cron mode'],
    };
  }

  if (!trimmed) {
    return {
      mode: resolvedMode,
      expression: trimmed,
      fields: [],
      explanation: '',
      nextRuns: [],
      valid: false,
      errors: ['Empty expression'],
    };
  }

  if (trimmed.length > MAX_EXPRESSION_LENGTH) {
    return {
      mode: resolvedMode,
      expression: trimmed.slice(0, MAX_EXPRESSION_LENGTH),
      fields: [],
      explanation: 'Invalid cron expression: Expression exceeds maximum length',
      nextRuns: [],
      valid: false,
      errors: ['Expression exceeds maximum length'],
    };
  }

  const parts = trimmed.split(/\s+/);
  const definitions = FIELD_DEFINITIONS[resolvedMode];

  if (parts.length !== definitions.length) {
    errors.push(`Expected ${definitions.length} fields, got ${parts.length}`);
  }

  const fields: ParsedCronField[] = [];
  for (let i = 0; i < definitions.length; i++) {
    const def = definitions[i];
    const raw = parts[i] || '';
    const parsed = parseField(raw, def.min, def.max, def.name, resolvedMode);
    fields.push(parsed);
    if (!parsed.valid && parsed.error) {
      errors.push(`${def.name}: ${parsed.error}`);
    }
  }

  if (errors.length === 0 && fields.length === definitions.length) {
    const calendarError = impossibleDateError(fields);
    if (calendarError) {
      errors.push(calendarError);
      fields[2].valid = false;
      fields[2].error = calendarError;
      fields[3].valid = false;
      fields[3].error = calendarError;
    }
  }

  const valid = errors.length === 0;
  let explanation = '';
  let nextRuns: { local: string; utc: string }[] = [];

  if (valid) {
    const descParts = fields.map(f => `${f.name}: ${f.description}`);
    explanation = `This cron runs when: ${descParts.join('; ')}.`;
    nextRuns = calculateNextRuns(fields, resolvedMode);
  } else {
    explanation = `Invalid cron expression: ${errors.join('; ')}`;
  }

  return {
    mode: resolvedMode,
    expression: trimmed,
    fields,
    explanation,
    nextRuns,
    valid,
    errors,
  };
}

function nextAbove(values: number[], current: number): number | null {
  for (const value of values) {
    if (value > current) return value;
  }
  return null;
}

function calculateNextRuns(fields: ParsedCronField[], mode: CronMode): { local: string; utc: string }[] {
  const results: { local: string; utc: string }[] = [];
  const started = new Date();
  let current = new Date(started.getTime());

  current.setSeconds(0, 0);
  current.setMinutes(current.getMinutes() + 1);

  const minuteField = fields[0];
  const hourField = fields[1];
  const domField = fields[2];
  const monthField = fields[3];
  const dowField = fields[4];

  const minuteValues = minuteField.values;
  const hourValues = hourField.values;
  const domValues = domField.values;
  const monthValues = monthField.values;
  const dowValues = dowField.values;
  if (minuteValues.length === 0 || hourValues.length === 0 || monthValues.length === 0) return results;

  const isAws = mode === 'aws';
  const domSpecified = domField.raw !== '*';
  const dowSpecified = dowField.raw !== '*';
  const startYear = started.getFullYear();
  let previous = 0;

  for (let steps = 0; steps < 100000 && results.length < 10; steps += 1) {
    if (Number.isNaN(current.getTime()) || current.getTime() <= previous) break;
    previous = current.getTime();

    if (results.length === 0 && current.getFullYear() > startYear + 2) break;
    if (current.getFullYear() > startYear + 80) break;

    if (!minuteValues.includes(current.getMinutes())) {
      const minute = nextAbove(minuteValues, current.getMinutes());
      if (minute === null) {
        current.setHours(current.getHours() + 1, minuteValues[0], 0, 0);
      } else {
        current.setMinutes(minute, 0, 0);
      }
      continue;
    }

    if (!hourValues.includes(current.getHours())) {
      const hour = nextAbove(hourValues, current.getHours());
      if (hour === null) {
        current.setDate(current.getDate() + 1);
        current.setHours(hourValues[0], minuteValues[0], 0, 0);
      } else {
        current.setHours(hour, minuteValues[0], 0, 0);
      }
      continue;
    }

    const month = current.getMonth() + 1;
    if (!monthValues.includes(month)) {
      const nextMonth = nextAbove(monthValues, month);
      if (nextMonth === null) {
        current.setFullYear(current.getFullYear() + 1, monthValues[0] - 1, 1);
      } else {
        current.setFullYear(current.getFullYear(), nextMonth - 1, 1);
      }
      current.setHours(hourValues[0], minuteValues[0], 0, 0);
      continue;
    }

    const dayOfMonth = current.getDate();
    let dayOfWeek = current.getDay();
    if (isAws) dayOfWeek = dayOfWeek === 0 ? 7 : dayOfWeek;

    const matchesDom = domValues.includes(dayOfMonth);
    const matchesDow = dowValues.includes(dayOfWeek);
    const matchesDay = domSpecified && dowSpecified
      ? matchesDom || matchesDow
      : domSpecified
        ? matchesDom
        : dowSpecified
          ? matchesDow
          : true;

    if (!matchesDay) {
      current.setDate(current.getDate() + 1);
      current.setHours(hourValues[0], minuteValues[0], 0, 0);
      continue;
    }

    const localStr = current.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
    const utcStr = current.toISOString().replace('T', ' ').replace('Z', ' UTC');
    results.push({ local: localStr, utc: utcStr });
    current.setMinutes(current.getMinutes() + 1);
  }

  return results;
}

export function getModeFromSelector(value: string): CronMode {
  switch (value) {
    case 'aws': return 'aws';
    case 'github': return 'github';
    default: return 'linux';
  }
}
