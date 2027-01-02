import { Setting, SliderComponent } from 'obsidian';

/** 슬라이더+숫자 입력 콤보의 외부 동적 제어 핸들 */
export interface SliderWithInputHandle {
	setLimits: (min: number, max: number, step?: number) => void;
	setValue: (val: number) => void;
}

/** 슬라이더 + 숫자 입력 콤보 */
export function addSliderWithInput(
	setting: Setting,
	opts: { min: number; max: number; step: number; value: number },
	onChange: (val: number) => void,
): SliderWithInputHandle {
	let min = opts.min;
	let max = opts.max;
	let step = opts.step;
	const isIntegerStep = (): boolean =>
		Number.isInteger(min) && Number.isInteger(max) && Number.isInteger(step);
	const clampValue = (n: number): number => {
		const normalized = isIntegerStep() ? Math.round(n) : n;
		return Math.min(max, Math.max(min, normalized));
	};
	const initialVal = Number.isFinite(opts.value) ? clampValue(opts.value) : min;
	const state = { val: initialVal };
	let sliderComp: SliderComponent | null = null;
	let inputElRef: HTMLInputElement | null = null;

	setting
		.addSlider(slider => {
			sliderComp = slider;
			slider
				.setLimits(min, max, step)
				.setValue(state.val)
				.onChange(val => {
					const normalized = clampValue(val);
					const inp =
						inputElRef ??
						slider.sliderEl.parentElement?.querySelector<HTMLInputElement>('.lumina-slider-number');
					if (inp) inp.value = String(normalized);
					if (normalized === state.val) return;
					state.val = normalized;
					onChange(normalized);
				});
			slider.sliderEl.addClass('lumina-slider-range');
		})
		.addText(text => {
			inputElRef = text.inputEl;
			text.inputEl.type = 'number';
			text.inputEl.inputMode = isIntegerStep() ? 'numeric' : 'decimal';
			text.inputEl.classList.add('lumina-slider-number');
			text.inputEl.min = String(min);
			text.inputEl.max = String(max);
			text.inputEl.step = String(step);
			text.inputEl.value = String(state.val);
			text.onChange(raw => {
				const trimmed = raw.trim();
				if (trimmed === '') return;
				const n = Number(trimmed);
				if (!Number.isFinite(n)) return;
				if (isIntegerStep() && !Number.isInteger(n)) return;
				if (n >= min && n <= max) {
					if (n === state.val) return;
					state.val = n;
					sliderComp?.setValue(n);
					onChange(n);
				}
			});
			// 포커스 해제 또는 Enter 시 빈 값/NaN은 직전 유효값으로 복원하고 범위 밖·소수 숫자는 정규화·클램핑한다.
			const commitInput = (): void => {
				const trimmed = text.inputEl.value.trim();
				const n = trimmed === '' ? Number.NaN : Number(trimmed);
				if (!Number.isFinite(n)) {
					text.inputEl.value = String(state.val);
					return;
				}
				const normalized = clampValue(n);
				text.inputEl.value = String(normalized);
				if (normalized !== state.val) {
					state.val = normalized;
					sliderComp?.setValue(normalized);
					onChange(normalized);
				}
			};
			text.inputEl.addEventListener('blur', commitInput);
			text.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter') {
					commitInput();
				}
			});
		});

	return {
		setLimits(newMin: number, newMax: number, newStep?: number): void {
			min = newMin;
			max = newMax;
			if (newStep !== undefined) {
				step = newStep;
			}
			sliderComp?.setLimits(min, max, step);
			if (inputElRef) {
				inputElRef.min = String(min);
				inputElRef.max = String(max);
				inputElRef.step = String(step);
				inputElRef.inputMode = isIntegerStep() ? 'numeric' : 'decimal';
			}
		},
		setValue(newVal: number): void {
			const normalized = Number.isFinite(newVal) ? clampValue(newVal) : state.val;
			state.val = normalized;
			sliderComp?.setValue(normalized);
			if (inputElRef) {
				inputElRef.value = String(normalized);
			}
		},
	};
}
