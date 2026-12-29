import { describe, it, expect, vi } from 'vitest';
import type { Setting, SliderComponent, TextComponent } from 'obsidian';
import { addSliderWithInput } from './controls';

describe('addSliderWithInput', () => {
	function createFakeSetting() {
		const controlEl = document.createElement('div');
		const sliderEl = document.createElement('input');
		sliderEl.type = 'range';
		const inputEl = document.createElement('input');
		controlEl.appendChild(sliderEl);
		controlEl.appendChild(inputEl);

		let sliderOnChange: ((val: number) => void) | undefined;
		let textOnChange: ((val: string) => void) | undefined;

		const sliderComp = {
			sliderEl,
			setLimits: vi.fn().mockImplementation((min: number, max: number, step: number) => {
				sliderEl.min = String(min);
				sliderEl.max = String(max);
				sliderEl.step = String(step);
				return sliderComp;
			}),
			setValue: vi.fn().mockImplementation((val: number) => {
				sliderEl.value = String(val);
				return sliderComp;
			}),
			onChange: vi.fn().mockImplementation((cb: (val: number) => void) => {
				sliderOnChange = cb;
				return sliderComp;
			}),
		} as unknown as SliderComponent;

		const textComp = {
			inputEl,
			onChange: vi.fn().mockImplementation((cb: (val: string) => void) => {
				textOnChange = cb;
				return textComp;
			}),
		} as unknown as TextComponent;

		const setting = {
			addSlider(cb: (s: SliderComponent) => void) {
				cb(sliderComp);
				return setting;
			},
			addText(cb: (t: TextComponent) => void) {
				cb(textComp);
				return setting;
			},
		} as unknown as Setting;

		return {
			setting,
			sliderEl,
			inputEl,
			sliderComp,
			triggerSliderChange: (val: number) => sliderOnChange?.(val),
			triggerTextChange: (raw: string) => textOnChange?.(raw),
		};
	}

	it('숫자 입력 시 유효 범위 내 값이면 슬라이더와 onChange가 함께 갱신된다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		addSliderWithInput(fake.setting, { min: 0, max: 100, step: 5, value: 20 }, onChange);

		fake.triggerTextChange('65');

		expect(fake.sliderComp.setValue).toHaveBeenCalledWith(65);
		expect(fake.sliderEl.value).toBe('65');
		expect(onChange).toHaveBeenCalledWith(65);
	});

	it('범위를 벗어나거나 NaN인 입력은 슬라이더와 onChange를 갱신하지 않는다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		addSliderWithInput(fake.setting, { min: 10, max: 50, step: 1, value: 20 }, onChange);
		vi.mocked(fake.sliderComp.setValue).mockClear();

		fake.triggerTextChange('5');
		fake.triggerTextChange('99');
		fake.triggerTextChange('abc');

		expect(fake.sliderComp.setValue).not.toHaveBeenCalled();
		expect(onChange).not.toHaveBeenCalled();
	});

	it('슬라이더 변경 시 숫자 입력칸과 onChange가 함께 갱신된다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		addSliderWithInput(fake.setting, { min: 0, max: 10, step: 1, value: 3 }, onChange);

		fake.triggerSliderChange(8);

		expect(fake.inputEl.value).toBe('8');
		expect(onChange).toHaveBeenCalledWith(8);
	});

	it('blur 시 빈 값이나 NaN은 직전 유효값으로 복원하고 onChange를 호출하지 않는다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		addSliderWithInput(fake.setting, { min: 10, max: 50, step: 1, value: 20 }, onChange);
		fake.inputEl.value = '';
		fake.inputEl.dispatchEvent(new Event('blur'));
		expect(fake.inputEl.value).toBe('20');
		expect(onChange).not.toHaveBeenCalled();

		fake.inputEl.value = 'abc';
		fake.inputEl.dispatchEvent(new Event('blur'));
		expect(fake.inputEl.value).toBe('20');
		expect(onChange).not.toHaveBeenCalled();
	});

	it('blur 시 범위 밖 값은 클램핑해 슬라이더·입력칸·onChange를 동기화하고 이미 경계값이면 중복 호출하지 않는다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		addSliderWithInput(fake.setting, { min: 10, max: 50, step: 1, value: 20 }, onChange);
		vi.mocked(fake.sliderComp.setValue).mockClear();

		fake.inputEl.value = '999';
		fake.inputEl.dispatchEvent(new Event('blur'));
		expect(fake.inputEl.value).toBe('50');
		expect(fake.sliderEl.value).toBe('50');
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenLastCalledWith(50);

		// 이미 경계값(50)인 상태에서 다시 범위 밖 값을 입력하고 blur하면 onChange를 중복 호출하지 않음
		onChange.mockClear();
		fake.inputEl.value = '100';
		fake.inputEl.dispatchEvent(new Event('blur'));
		expect(fake.inputEl.value).toBe('50');
		expect(onChange).not.toHaveBeenCalled();

		fake.inputEl.value = '-5';
		fake.inputEl.dispatchEvent(new Event('blur'));
		expect(fake.inputEl.value).toBe('10');
		expect(fake.sliderEl.value).toBe('10');
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenLastCalledWith(10);
	});

	it('반환된 핸들로 setLimits와 setValue를 동적으로 갱신할 수 있다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		const handle = addSliderWithInput(fake.setting, { min: 0, max: 100, step: 10, value: 80 }, onChange);
		vi.mocked(fake.sliderComp.setLimits).mockClear();
		vi.mocked(fake.sliderComp.setValue).mockClear();

		handle.setLimits(0, 50, 5);
		expect(fake.sliderComp.setLimits).toHaveBeenCalledWith(0, 50, 5);
		expect(fake.inputEl.min).toBe('0');
		expect(fake.inputEl.max).toBe('50');
		expect(fake.inputEl.step).toBe('5');

		handle.setValue(50);
		expect(fake.sliderComp.setValue).toHaveBeenCalledWith(50);
		expect(fake.inputEl.value).toBe('50');
		expect(onChange).not.toHaveBeenCalled();

		// 갱신된 상한(50)이 onChange와 blur 클램핑에도 반영되어야 함
		fake.triggerTextChange('60');
		expect(onChange).not.toHaveBeenCalled();
	});

	it('정수 슬라이더는 입력 중 소수·부분 문자열을 무시하고 blur/Enter 시 반올림·클램핑해 동기화한다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		addSliderWithInput(fake.setting, { min: 1, max: 14, step: 1, value: 3 }, onChange);
		vi.mocked(fake.sliderComp.setValue).mockClear();

		expect(fake.inputEl.inputMode).toBe('numeric');

		// 입력 중 소수나 잘못된 문자열은 저장하지 않음
		fake.triggerTextChange('4.7');
		fake.triggerTextChange('5abc');
		expect(onChange).not.toHaveBeenCalled();
		expect(fake.sliderComp.setValue).not.toHaveBeenCalled();

		// blur 시 소수는 반올림되어 슬라이더·입력칸·onChange가 함께 동기화됨
		fake.inputEl.value = '4.7';
		fake.inputEl.dispatchEvent(new Event('blur'));
		expect(fake.inputEl.value).toBe('5');
		expect(fake.sliderEl.value).toBe('5');
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenLastCalledWith(5);

		// Enter 키 입력 시에도 범위 밖 값을 즉시 클램핑·동기화함
		fake.inputEl.value = '99';
		fake.inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(fake.inputEl.value).toBe('14');
		expect(fake.sliderEl.value).toBe('14');
		expect(onChange).toHaveBeenCalledTimes(2);
		expect(onChange).toHaveBeenLastCalledWith(14);

		// 동일 값으로 다시 blur해도 중복 호출하지 않음
		onChange.mockClear();
		fake.inputEl.dispatchEvent(new Event('blur'));
		expect(onChange).not.toHaveBeenCalled();
	});

	it('소수 step 슬라이더는 소수 입력을 허용하고 decimal inputMode를 설정한다', () => {
		const onChange = vi.fn();
		const fake = createFakeSetting();

		addSliderWithInput(fake.setting, { min: 0, max: 2, step: 0.1, value: 0.7 }, onChange);
		expect(fake.inputEl.inputMode).toBe('decimal');

		fake.triggerTextChange('1.3');
		expect(fake.sliderEl.value).toBe('1.3');
		expect(onChange).toHaveBeenCalledWith(1.3);
	});
});
