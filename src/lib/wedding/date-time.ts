type DateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

const dateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>();

function dateTimeFormatter(timezone: string) {
  const cached = dateTimeFormatterCache.get(timezone);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  dateTimeFormatterCache.set(timezone, formatter);
  return formatter;
}

function zonedParts(instant: Date, timezone: string): DateTimeParts | null {
  if (Number.isNaN(instant.getTime())) return null;

  try {
    const values: Record<string, number> = {};
    for (const { type, value } of dateTimeFormatter(timezone).formatToParts(
      instant,
    )) {
      if (type !== "literal") values[type] = Number(value);
    }

    if (
      ![
        values.year,
        values.month,
        values.day,
        values.hour,
        values.minute,
      ].every(Number.isFinite)
    ) {
      return null;
    }

    return {
      year: values.year,
      month: values.month,
      day: values.day,
      hour: values.hour,
      minute: values.minute,
    };
  } catch {
    return null;
  }
}

function sameParts(left: DateTimeParts, right: DateTimeParts) {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.hour === right.hour &&
    left.minute === right.minute
  );
}

export function isValidTimeZone(timezone: string) {
  return zonedParts(new Date(0), timezone) !== null;
}

export function formatWeddingDateLabel(date: string, timezone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: timezone,
    year: "numeric",
  }).format(new Date(date));
}

export function formatWeddingTimeLabel(date: string, timezone: string) {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h12",
    timeZone: timezone,
  })
    .format(new Date(date))
    .toUpperCase();
}

export function splitDateTime(
  value: string | null | undefined,
  timezone: string,
) {
  if (!value) return { date: "", time: "" };

  const parts = zonedParts(new Date(value), timezone);
  if (!parts) return { date: "", time: "" };

  return {
    date: `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`,
    time: `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`,
  };
}

export function composeDateTime(date: string, time: string, timezone: string) {
  const dateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = time.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!dateMatch || !timeMatch || !isValidTimeZone(timezone)) return "";

  const target: DateTimeParts = {
    year: Number(dateMatch[1]),
    month: Number(dateMatch[2]),
    day: Number(dateMatch[3]),
    hour: Number(timeMatch[1]),
    minute: Number(timeMatch[2]),
  };
  const targetDate = new Date(
    Date.UTC(target.year, target.month - 1, target.day),
  );
  if (
    targetDate.getUTCFullYear() !== target.year ||
    targetDate.getUTCMonth() !== target.month - 1 ||
    targetDate.getUTCDate() !== target.day
  ) {
    return "";
  }

  const wallClockAsUtc = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
  );
  const offsets = new Set<number>();

  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = new Date(wallClockAsUtc + hours * 60 * 60 * 1000);
    const parts = zonedParts(sample, timezone);
    if (!parts) return "";

    offsets.add(
      Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
      ) - sample.getTime(),
    );
  }

  const matches = [...offsets]
    .map((offset) => new Date(wallClockAsUtc - offset))
    .filter((candidate) => {
      const parts = zonedParts(candidate, timezone);
      return parts !== null && sameParts(parts, target);
    })
    .sort((left, right) => left.getTime() - right.getTime());

  // For a repeated local time during a daylight-saving transition, choose its
  // first occurrence. Nonexistent local times during a transition are rejected.
  return matches[0]?.toISOString() ?? "";
}
