// Pure helpers (no DOM), unit-tested.

/** Clean tick values from 0 to at least max: 0 / 1 / 2 …, 0 / 5 / 10 …, 0 / 20 / 40 … */
export function niceTicks(max: number, count = 4): number[] {
	if (!(max > 0)) return [0, 1];
	const raw = max / count;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
	const ticks: number[] = [];
	for (let v = 0; v < max + step * 0.999; v += step)
		ticks.push(Number(v.toFixed(10)));
	return ticks;
}
