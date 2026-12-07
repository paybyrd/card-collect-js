import { validateFields } from './validations';

describe('validateFields - CVV', () => {
	const cvvError = (cardValue: string | undefined, cvvValue: string) =>
		validateFields({ cardValue, cvvValue }).errors['cc-cvc']?.type;

	it('requires 4 digits for Amex', () => {
		expect(cvvError('378282246310005', '123')).toBe('invalidCVV');
		expect(cvvError('3782 8224 6310 005', '123')).toBe('invalidCVV');
		expect(cvvError('378282246310005', '1234')).toBeUndefined();
	});

	it('keeps accepting 3 or 4 digits for other brands', () => {
		for (const cvv of ['123', '1234']) {
			expect(cvvError('4111111111111111', cvv)).toBeUndefined();
			expect(cvvError('5555555555554444', cvv)).toBeUndefined();
		}
	});

	it('keeps accepting 3 or 4 digits when the card number is not validated with it', () => {
		expect(cvvError(undefined, '123')).toBeUndefined();
		expect(cvvError(undefined, '12')).toBe('invalidCVV');
	});
});
