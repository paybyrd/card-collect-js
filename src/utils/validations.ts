import { ValidateFieldsProps, ErrorData, GenerateErrorProps } from '../types/types';
import { validateCreditCard } from './cardValidation';

export const regexOnlyNumbers = (value: string) => {
	return value.replace(/[^0-9]/g, '');
};

const dateFormatRegex = new RegExp(/^\d{2}\/\d{2}$/);
const cvvRegex = new RegExp(/^[0-9]{3,4}$/);
// Amex takes a 4-digit CVV only; same pattern as `getBrandByCardNumber` and the PCI pages.
const amexCvvRegex = new RegExp(/^[0-9]{4}$/);
const isAmexNumber = (cardValue?: string) => /^3[47][0-9]{13}$/.test(regexOnlyNumbers(cardValue || ''));

export const validateFields = ({
	holderValue,
	cardValue,
	dateValue,
	cvvValue,
	i18nMessages
}: ValidateFieldsProps) => {
	const errors: Record<string, ErrorData> = {};

	// Card Holder Validations
	if (holderValue !== undefined) {
		if (!holderValue) {
			errors['cc-holder'] = {
				type: 'required',
				message: i18nMessages?.requiredField || 'This field is required'
			};
		}
	}

	// Card Number Validations
	if (cardValue !== undefined) {
		const cardData = validateCreditCard(cardValue);

		if (!cardValue) {
			errors['cc-number'] = {
				type: 'required',
				message: i18nMessages?.requiredField || 'This field is required'
			};
		} else if (cardValue.length < 14 || !cardData.success) {
			errors['cc-number'] = {
				type: 'invalidCard',
				message: i18nMessages?.invalidCardNumber || 'The card number must be valid'
			};
		}
	}

	// Card Expiration Date Validations
	if (dateValue !== undefined) {
		if (!dateValue) {
			errors['cc-expiration-date'] = {
				type: 'required',
				message: i18nMessages?.requiredField || 'This field is required'
			};
		} else if (!dateFormatRegex.test(dateValue)) {
			errors['cc-expiration-date'] = {
				type: 'invalidDate',
				message: i18nMessages?.invalidExpirationDate || 'The expiration date must be valid'
			};
		} else {
			const [month, year] = dateValue.split('/');
			const expMonth = parseInt(month);
			const expYear = year.length === 2 ? 2000 + parseInt(year) : parseInt(year);
			const now = new Date();
			const currentYear = now.getFullYear();
			const currentMonth = now.getMonth() + 1;

			if (expMonth < 1 || expMonth > 12) {
				errors['cc-expiration-date'] = {
					type: 'invalidDate',
					message: i18nMessages?.invalidExpirationDate || 'The expiration date must be valid'
				};
			} else if (expYear < currentYear || (expYear === currentYear && expMonth < currentMonth)) {
				errors['cc-expiration-date'] = {
					type: 'expiredCard',
					message: i18nMessages?.expiredCard || 'The card has expired'
				};
			}
		}
	}

	// Card CVV Validations
	if (cvvValue !== undefined) {
		if (!cvvValue || cvvValue === '') {
			errors['cc-cvc'] = {
				type: 'required',
				message: i18nMessages?.requiredField || 'This field is required'
			};
		} else if (!(isAmexNumber(cardValue) ? amexCvvRegex : cvvRegex).test(cvvValue)) {
			errors['cc-cvc'] = {
				type: 'invalidCVV',
				message: i18nMessages?.invalidCVV || 'The CVV must be valid'
			};
		}
	}

	return {
		isValid: Object.keys(errors).length === 0,
		errors
	};
};

// V2 frames report an error code; the message stays with the consumer's i18n.
export const getErrorMessage = (type: string, i18nMessages?: ValidateFieldsProps['i18nMessages']) => {
	switch (type) {
		case 'invalidCard':
			return i18nMessages?.invalidCardNumber || 'The card number must be valid';
		case 'invalidDate':
			return i18nMessages?.invalidExpirationDate || 'The expiration date must be valid';
		case 'expiredCard':
			return i18nMessages?.expiredCard || 'The card has expired';
		case 'invalidCVV':
			return i18nMessages?.invalidCVV || 'The CVV must be valid';
		default:
			return i18nMessages?.requiredField || 'This field is required';
	}
};

export const clearValidations =(fields: Array<HTMLElement | null>) => {
	return fields.map((field) => {
		if (!field) return;

		field.classList.remove('form-error');
	});
};

export const generateError = ({ field, displayErrors, errorData }: GenerateErrorProps) => {
	if (!field) return;

	field.classList.add('form-error');

	if (displayErrors) {
		const wrapper = field.querySelector('.form-field-error');

		if (wrapper) {
			wrapper.innerHTML = errorData.message;
		}
	}
};
