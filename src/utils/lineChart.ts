// Path geometry for the price chart, in a square unit space the svg stretches over its box
// (preserveAspectRatio none), so a coordinate over the size is also a share of the box.

export const lineChartSize = 1000
// kept free above the highest and below the lowest point, for the stroke and the marker
const verticalPadding = 40

export interface ChartPoint { time: number, price: number }
export interface ChartCoordinate { x: number, y: number }

// x runs with time rather than with the index: the points of a series are not evenly spaced
export function lineChartCoordinates(points: ChartPoint[]): ChartCoordinate[] {
  const first = points[0], last = points.at(-1);
  if (!first || !last) return [];
  let low = Infinity, high = -Infinity;
  for (const { price } of points) {
    if (price < low) low = price;
    if (price > high) high = price;
  }
  const timeSpan = last.time - first.time;
  const priceSpan = high - low;
  const drawHeight = lineChartSize - 2 * verticalPadding;
  return points.map(({ time, price }) => ({
    x: timeSpan ? ((time - first.time) / timeSpan) * lineChartSize : lineChartSize / 2,
    // a flat series runs through the middle
    y: priceSpan ? verticalPadding + (1 - (price - low) / priceSpan) * drawHeight : lineChartSize / 2,
  }));
}

export function linePath(coordinates: ChartCoordinate[]): string {
  return coordinates.map(({ x, y }, index) => `${index ? 'L' : 'M'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
}

export function areaPath(coordinates: ChartCoordinate[]): string {
  const first = coordinates[0], last = coordinates.at(-1);
  if (!first || !last) return '';
  return `${linePath(coordinates)} L ${last.x.toFixed(1)} ${lineChartSize} L ${first.x.toFixed(1)} ${lineChartSize} Z`;
}

// expects the coordinates in ascending x
export function nearestIndex(coordinates: ChartCoordinate[], x: number): number {
  let lowIndex = 0, highIndex = coordinates.length - 1;
  while (highIndex - lowIndex > 1) {
    const middle = (lowIndex + highIndex) >> 1;
    if (coordinates[middle]!.x <= x) lowIndex = middle;
    else highIndex = middle;
  }
  const lowDistance = Math.abs(coordinates[lowIndex]!.x - x);
  const highDistance = Math.abs(coordinates[highIndex]!.x - x);
  return highDistance < lowDistance ? highIndex : lowIndex;
}
