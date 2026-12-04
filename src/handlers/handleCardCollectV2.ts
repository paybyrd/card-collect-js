import {
	CardCollectProps,
	CardCollectResponse,
	CardFieldId,
	CardFieldState,
	CardFormState,
	CardToken,
	FieldChangeEvent,
	TokenizeResult
} from '../types/types';
import { generateError, getErrorMessage } from '../utils/validations';

// V2: the card never reaches this page.
//
// Each PCI frame gets a private MessagePort in one PB_V3_INIT message, posted
// to the fields origin only. Every later message travels on those ports, so
// there is no window listener here and no '*' anywhere. A hidden controller
// frame of the same origin reads the fields and calls the token API; this page
// only receives field state and, at the end, the token.

const FIELDS: { id: CardFieldId; placeholder: string; i18nKey: 'holderName' | 'cardNumber' | 'expDate' | 'cvv' }[] = [
	{ id: 'cc-holder', placeholder: 'Card Holder', i18nKey: 'holderName' },
	{ id: 'cc-number', placeholder: 'Card Number', i18nKey: 'cardNumber' },
	{ id: 'cc-expiration-date', placeholder: 'MM/YY', i18nKey: 'expDate' },
	{ id: 'cc-cvc', placeholder: 'CVV', i18nKey: 'cvv' }
];

const TOKENIZE_TIMEOUT_MS = 30000;

const randomId = () => {
	const bytes = new Uint8Array(24);
	window.crypto.getRandomValues(bytes);
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const handleCardCollectV2 = ({
	onCardCollectFrameLoaded,
	onFieldChange,
	onDCCData,
	onCardBrandCodeChange,
	pciFieldsBasePath = 'https://pci-components.paybyrd.com',
	dccUrl,
	validateOnFrame,
	i18nMessages,
	displayErrors,
	css,
	env = 'production',
	autoTokenize = false,
	autoTokenizeDebounceMs = 300,
	reuseTokenOnSubmit = false,
	onFormStateChange,
	onTokenChange
}: CardCollectProps = {}): CardCollectResponse => {
	const basePath = pciFieldsBasePath.replace(/\/+$/, '');
	const fieldsOrigin = new URL(basePath).origin;
	const sessionId = randomId();

	const wrappers: Partial<Record<CardFieldId, HTMLElement>> = {};
	FIELDS.forEach(({ id }) => {
		const wrapper = document.getElementById(id);
		if (wrapper) wrappers[id] = wrapper;
	});

	const mountedFields = FIELDS.map(({ id }) => id).filter((id) => wrappers[id]);

	const fieldStates: Partial<Record<CardFieldId, CardFieldState>> = {};
	mountedFields.forEach((field) => {
		fieldStates[field] = { isEmpty: true, isValid: false, errorType: 'required' };
	});

	const fieldPorts: Partial<Record<CardFieldId, MessagePort>> = {};
	let controllerPort: MessagePort | null = null;
	let controllerFrame: HTMLIFrameElement | null = null;

	const pendingTokenizations: Record<string, (result: TokenizeResult) => void> = {};

	let tokenResponse: Record<string, string> | null = null;
	let isTokenStale = true;
	let tokenizeTimer: ReturnType<typeof setTimeout> | null = null;
	let tokenizeSequence = 0;
	let isDestroyed = false;

	const getFormState = (): CardFormState => ({
		fields: { ...fieldStates },
		isValid: mountedFields.every((field) => fieldStates[field]?.isValid === true)
	});

	// --- Frame wiring ---------------------------------------------------------

	const readyFrames: Record<string, true> = {};
	const expectedFrames = mountedFields.length + 1; // + controller

	const markReady = (name: string) => {
		if (readyFrames[name]) return;
		readyFrames[name] = true;

		if (Object.keys(readyFrames).length === expectedFrames) {
			onCardCollectFrameLoaded?.();
		}
	};

	// Hands a fresh port to the frame on every load (a reload gets a new one).
	// targetOrigin pins the handshake to the fields origin: if the frame was
	// navigated anywhere else, the browser drops the message.
	const connectFrame = (
		iframe: HTMLIFrameElement,
		init: Record<string, unknown>,
		onMessage: (data: Record<string, unknown>) => void,
		onPort: (port: MessagePort) => void
	) => {
		iframe.addEventListener('load', () => {
			if (isDestroyed) return;

			const channel = new MessageChannel();
			channel.port1.onmessage = (event: MessageEvent) => onMessage(event.data || {});
			onPort(channel.port1);

			iframe.contentWindow?.postMessage({ type: 'PB_V3_INIT', sessionId, env, ...init }, fieldsOrigin, [
				channel.port2
			]);
		});
	};

	const createFrame = (src: string, id: string) => {
		const iframe = document.createElement('iframe');
		iframe.src = src;
		iframe.id = id;
		iframe.style.border = '0';
		return iframe;
	};

	// --- Field messages -------------------------------------------------------

	function handleFieldChange(field: CardFieldId, state: CardFieldState) {
		const wasValid = getFormState().isValid;

		fieldStates[field] = state;

		const formState = getFormState();
		onFormStateChange?.(formState);

		// Any edit supersedes a tokenization already in flight.
		tokenizeSequence++;
		isTokenStale = true;

		if (tokenResponse) {
			tokenResponse = null;
			onTokenChange?.(null);
		}

		if (!autoTokenize) return;

		if (tokenizeTimer) clearTimeout(tokenizeTimer);
		if (!formState.isValid) return;

		if (!wasValid) {
			tokenize();
		} else {
			tokenizeTimer = setTimeout(tokenize, autoTokenizeDebounceMs);
		}
	}

	const handleFieldMessage = (field: CardFieldId) => (data: Record<string, unknown>) => {
		switch (data.type) {
			case 'READY':
				markReady(field);
				break;

			case 'FIELD_CHANGE': {
				// The field comes from the port, never from the message body.
				const state: CardFieldState = {
					isEmpty: data.isEmpty === true,
					isValid: data.isValid === true,
					errorType: typeof data.errorType === 'string' ? data.errorType : null
				};
				const event: FieldChangeEvent = { type: 'PB_PCI_FIELD_CHANGE', field, ...state };

				onFieldChange?.(event);
				handleFieldChange(field, state);
				break;
			}

			case 'CARD_BRAND':
				if (field === 'cc-number' && typeof data.brand === 'string') {
					onCardBrandCodeChange?.(data.brand);
				}
				break;

			case 'DCC_DATA':
				// Same shape V2 hands to onDCCData.
				if (field === 'cc-number') onDCCData?.({ type: 'PB_PCI_DCC_DATA', data: data.data });
				break;
		}
	};

	FIELDS.forEach(({ id, placeholder, i18nKey }) => {
		const wrapper = wrappers[id];
		if (!wrapper) return;

		const iframe = createFrame(`${basePath}/v3/field.html?field=${encodeURIComponent(id)}`, id);
		iframe.classList.add('pb-secure-field');
		iframe.style.width = '100%';
		iframe.style.height = '100%';

		connectFrame(
			iframe,
			{ placeholder: i18nMessages?.[i18nKey] || placeholder, css, dccUrl: id === 'cc-number' ? dccUrl : undefined },
			handleFieldMessage(id),
			(port) => {
				fieldPorts[id]?.close();
				fieldPorts[id] = port;
			}
		);

		wrapper.append(iframe);
	});

	// --- Controller -----------------------------------------------------------

	controllerFrame = createFrame(`${basePath}/v3/controller.html`, 'pb-card-collect-controller');
	controllerFrame.setAttribute('aria-hidden', 'true');
	controllerFrame.tabIndex = -1;
	Object.assign(controllerFrame.style, {
		position: 'absolute',
		width: '0',
		height: '0',
		visibility: 'hidden'
	});

	connectFrame(
		controllerFrame,
		{ fields: mountedFields },
		(data) => {
			if (data.type === 'READY') markReady('controller');

			if (data.type === 'TOKENIZE_RESULT' && typeof data.requestId === 'string') {
				const resolve = pendingTokenizations[data.requestId];
				delete pendingTokenizations[data.requestId];
				resolve?.(data as unknown as TokenizeResult);
			}
		},
		(port) => {
			controllerPort?.close();
			controllerPort = port;
		}
	);

	document.body.append(controllerFrame);

	const requestToken = (): Promise<TokenizeResult> =>
		new Promise((resolve) => {
			if (!controllerPort) {
				resolve({ ok: false, status: 0, error: 'not_ready' });
				return;
			}

			const requestId = randomId();
			const timer = setTimeout(() => {
				delete pendingTokenizations[requestId];
				resolve({ ok: false, status: 0, error: 'timeout' });
			}, TOKENIZE_TIMEOUT_MS);

			pendingTokenizations[requestId] = (result) => {
				clearTimeout(timer);
				resolve(result);
			};

			controllerPort.postMessage({ type: 'TOKENIZE', requestId });
		});

	// --- Errors ---------------------------------------------------------------

	const toErrorData = (errors: Partial<Record<CardFieldId, string>> = {}) => {
		const errorData: Record<string, { type: string; message: string }> = {};

		Object.entries(errors).forEach(([field, type]) => {
			errorData[field] = { type: type as string, message: getErrorMessage(type as string, i18nMessages) };
		});

		return errorData;
	};

	const showErrors = (errors: Record<string, { type: string; message: string }>) => {
		Object.entries(errors).forEach(([field, errorData]) => {
			const wrapper = wrappers[field as CardFieldId];
			if (!wrapper) return;

			generateError({ field: wrapper, displayErrors, errorData });
			fieldPorts[field as CardFieldId]?.postMessage({
				type: 'FIELD_ERROR',
				message: errorData.message,
				show: validateOnFrame
			});
		});
	};

	// Like V2, only the frames are cleared; the wrapper's error class is the
	// consumer's to manage.
	const clearErrors = () => {
		Object.values(fieldPorts).forEach((port) => port?.postMessage({ type: 'CLEAR_ERROR' }));
	};

	// --- Tokenization ---------------------------------------------------------

	const toTokenResponse = (data: TokenizeResult['data']) => data as unknown as Record<string, string>;

	async function tokenize() {
		const sequence = tokenizeSequence;
		const result = await requestToken();

		if (sequence !== tokenizeSequence || !result.ok || !result.data?.tokenId) return;

		tokenResponse = toTokenResponse(result.data);
		isTokenStale = false;

		onTokenChange?.({
			tokenId: result.data.tokenId,
			cardTokenIds: result.data.cardTokenIds,
			correlationId: result.data.correlationId
		} as CardToken);
	}

	const submit = async () => {
		clearErrors();

		if (reuseTokenOnSubmit && !isTokenStale && tokenResponse) {
			return { status: 200, data: tokenResponse };
		}

		const result = await requestToken();

		if (result.error === 'invalid_fields') {
			const errors = toErrorData(result.errors);
			showErrors(errors);
			return Promise.reject(errors);
		}

		// Same contract as V2: validation errors reject; anything else resolves
		// with status 200, and a failed tokenization is told apart by the missing
		// tokenId (V2 handed back the API's error body the same way).
		if (!result.ok || !result.data) {
			return {
				status: 200,
				data: { error: result.error || '', code: result.code || '', message: result.message || '' }
			};
		}

		return { status: 200, data: toTokenResponse(result.data) };
	};

	const destroy = () => {
		isDestroyed = true;
		if (tokenizeTimer) clearTimeout(tokenizeTimer);
		Object.values(fieldPorts).forEach((port) => port?.close());
		controllerPort?.close();
		controllerFrame?.remove();
	};

	return { cardCollect_submit: submit, destroy };
};

export default handleCardCollectV2;
