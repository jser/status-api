import { JSerStat } from "@jser/stat";

export type StatusData = {
  average: number;
  median: number;
  current: number;
};

export function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function median(values: number[]): number {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) {
    return sorted[middle];
  }

  return (sorted[middle - 1] + sorted[middle]) / 2;
}

export function calculateStatus(stat: JSerStat): StatusData {
  const weeks = stat.getJSerWeeks();
  const latestWeek = weeks.at(-1);

  if (!latestWeek) {
    throw new Error("JSer.infoの記事データが空です");
  }

  const unpublishedItems = stat.findItemsBetween(
    latestWeek.endDate,
    new Date(),
  );
  const itemCounts = weeks.map((week) => week.items.length);

  return {
    average: average(itemCounts),
    median: median(itemCounts),
    current: unpublishedItems.length,
  };
}

type JSerStatArguments = ConstructorParameters<typeof JSerStat>;

export function createStatus(
  items: JSerStatArguments[0],
  posts: JSerStatArguments[1],
): StatusData {
  return calculateStatus(new JSerStat(items, posts));
}
