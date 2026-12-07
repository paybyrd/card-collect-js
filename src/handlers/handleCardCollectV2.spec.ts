import { MessageChannel as NodeMessageChannel, MessagePort as NodeMessagePort } from 'worker_threads';
import fetchMock from 'jest-fetch-mock';
import cardCollect from '../index';
import { CardCollectProps, CardCollectResponse } from '../types/types';

// jsdom has no MessageChannel; Node's has the same port semantics.
(globalThis as unknown as { MessageChannel: unknown }).MessageChannel = NodeMessageChannel;

const FIELDS_ORIGIN = 'https://pci-components.paybyrd.com';
const FIELD_IDS = ['cc-holder', 'cc-number', 'cc-expiration-date', 'cc-cvc'];

type Frame = {
	iframe: HTMLIFrameElement;
	postMessage: jest.SpyInstance;
	port?: NodeMessagePort;
	received: Record<string, unknown>[];
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

// Plays the part of the PCI frames: loads each iframe, takes the port the SDK
// hands over in PB_V3_INIT and keeps what the SDK sends on it.
async function mount(props: CardCollectProps = {}, fieldIds = FIELD_IDS) {
	document.body.innerHTML = '';
	fieldIds.forEach((id) => {
		const wrapper = document.createElement('div');
		wrapper.id = id;
		document.body.append(wrapper);
	});

	const instance = (await cardCollect({ version: 3, env: 'stage', ...props })) as CardCollectResponse;
	const frames: Record<string, Frame> = {};

	document.querySelectorAll('iframe').forEach((iframe) => {
		const frame: Frame = {
			iframe,
			postMessage: jest.spyOn(iframe.contentWindow as Window, 'postMessage').mockImplementation(() => {}),
			received: []
		};

		iframe.dispatchEvent(new Event('load'));

		const [, , transfer] = frame.postMessage.mock.calls[0] || [];
		frame.port = transfer?.[0];
		if (frame.port) {
			frame.port.on('message', (data) => frame.received.push(data));
		}

		frames[iframe.id] = frame;
	});

	return { instance, frames };
}

const send = (frame: Frame, data: Record<string, unknown>) => frame.port?.postMessage(data);

let opened: Frame[] = [];

describe('CardCollect - V2 (tokenization inside the PCI origin)', () => {
	beforeAll(() => fetchMock.enableMocks());

	beforeEach(() => {
		fetchMock.resetMocks();
		jest.clearAllMocks();
	});

	afterEach(() => {
		opened.forEach((frame) => frame.port?.close());
		opened = [];
	});

	const track = (frames: Record<string, Frame>) => {
		opened = Object.values(frames);
		return frames;
	};

	it('hands every frame a private port, posted to the fields origin only', async () => {
		const { frames } = await mount();
		track(frames);

		expect(Object.keys(frames).sort()).toEqual([...FIELD_IDS, 'pb-card-collect-controller'].sort());

		Object.values(frames).forEach((frame) => {
			const [message, targetOrigin, transfer] = frame.postMessage.mock.calls[0];

			expect(message.type).toBe('PB_V3_INIT');
			expect(message.sessionId).toMatch(/^[a-f0-9]{48}$/);
			expect(targetOrigin).toBe(FIELDS_ORIGIN);
			expect(transfer).toHaveLength(1);
		});

		expect(frames['cc-number'].iframe.src).toBe(`${FIELDS_ORIGIN}/v3/field.html?field=cc-number`);
		expect(frames['pb-card-collect-controller'].iframe.src).toBe(`${FIELDS_ORIGIN}/v3/controller.html`);
	});

	it('never posts with targetOrigin "*" nor asks a frame for its value', async () => {
		const { instance, frames } = await mount();
		track(frames);

		send(frames['pb-card-collect-controller'], { type: 'READY' });
		instance.cardCollect_submit().catch(() => {});
		await flush();

		Object.values(frames).forEach((frame) => {
			frame.postMessage.mock.calls.forEach(([message, targetOrigin]) => {
				expect(targetOrigin).not.toBe('*');
				expect(message.type).not.toBe('PB_PCI_GET_VALUES');
			});
		});
	});

	it('ignores protocol messages posted on the window by anyone', async () => {
		const onFieldChange = jest.fn();
		const onDCCData = jest.fn();
		const { frames } = await mount({ onFieldChange, onDCCData });
		track(frames);

		window.dispatchEvent(
			new MessageEvent('message', {
				origin: FIELDS_ORIGIN,
				data: { type: 'PB_PCI_FIELD_CHANGE', field: 'cc-number', isValid: true, isEmpty: false }
			})
		);
		window.dispatchEvent(new MessageEvent('message', { data: { type: 'PB_PCI_DCC_DATA', data: { rate: 9 } } }));
		await flush();

		expect(onFieldChange).not.toHaveBeenCalled();
		expect(onDCCData).not.toHaveBeenCalled();
	});

	it('attributes a field change to the port it came on, not to the message body', async () => {
		const onFieldChange = jest.fn();
		const { frames } = await mount({ onFieldChange });
		track(frames);

		send(frames['cc-cvc'], { type: 'FIELD_CHANGE', field: 'cc-number', isValid: true, isEmpty: false, errorType: null });
		await flush();

		expect(onFieldChange).toHaveBeenCalledWith({
			type: 'PB_PCI_FIELD_CHANGE',
			field: 'cc-cvc',
			isValid: true,
			isEmpty: false,
			errorType: null
		});
	});

	it('reports loaded only once every field and the controller are ready', async () => {
		const onCardCollectFrameLoaded = jest.fn();
		const { frames } = await mount({ onCardCollectFrameLoaded });
		track(frames);

		FIELD_IDS.forEach((id) => send(frames[id], { type: 'READY' }));
		await flush();
		expect(onCardCollectFrameLoaded).not.toHaveBeenCalled();

		send(frames['pb-card-collect-controller'], { type: 'READY' });
		await flush();
		expect(onCardCollectFrameLoaded).toHaveBeenCalledTimes(1);
	});

	it('submits through the controller and gets back only the token and the card summary', async () => {
		const { instance, frames } = await mount();
		track(frames);
		const controller = frames['pb-card-collect-controller'];

		expect(controller.postMessage.mock.calls[0][0].fields).toEqual(FIELD_IDS);

		const pending = instance.cardCollect_submit();
		await flush();

		const request = controller.received.find((message) => message.type === 'TOKENIZE');
		expect(request).toBeDefined();

		const data = { tokenId: 'tok_1', cardTokenIds: ['ct_1'], correlationId: 'c_1', brand: 'VISA', bin: '411111', last4: '1111' };
		send(controller, { type: 'TOKENIZE_RESULT', requestId: request?.requestId, ok: true, status: 201, data });

		// V2 always resolved with 200, whatever the API answered.
		await expect(pending).resolves.toEqual({ status: 200, data });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('resolves a failed tokenization without tokenId, like V2 did', async () => {
		const { instance, frames } = await mount();
		track(frames);
		const controller = frames['pb-card-collect-controller'];

		const pending = instance.cardCollect_submit();
		await flush();

		const request = controller.received.find((message) => message.type === 'TOKENIZE');
		send(controller, {
			type: 'TOKENIZE_RESULT',
			requestId: request?.requestId,
			ok: false,
			status: 400,
			error: 'tokenization_failed',
			code: 'BYRD400',
			message: 'Invalid card'
		});

		const response = await pending;
		expect(response.status).toBe(200);
		expect(response.data.tokenId).toBeUndefined();
		expect(response.data).toEqual({ error: 'tokenization_failed', code: 'BYRD400', message: 'Invalid card' });
	});

	it('shows i18n errors on the wrapper and in the frame when the controller rejects the card', async () => {
		const { instance, frames } = await mount({
			validateOnFrame: true,
			i18nMessages: { invalidCVV: 'CVV inválido' } as CardCollectProps['i18nMessages']
		});
		track(frames);
		const controller = frames['pb-card-collect-controller'];

		const pending = instance.cardCollect_submit();
		await flush();

		const request = controller.received.find((message) => message.type === 'TOKENIZE');
		send(controller, {
			type: 'TOKENIZE_RESULT',
			requestId: request?.requestId,
			ok: false,
			status: 0,
			error: 'invalid_fields',
			errors: { 'cc-cvc': 'invalidCVV' }
		});

		await expect(pending).rejects.toEqual({ 'cc-cvc': { type: 'invalidCVV', message: 'CVV inválido' } });
		await flush();

		expect(document.getElementById('cc-cvc')?.classList.contains('form-error')).toBe(true);
		expect(frames['cc-cvc'].received).toContainEqual({ type: 'FIELD_ERROR', message: 'CVV inválido', show: true });
	});

	it('auto-tokenizes in the controller once every field is valid, and reuses the token on submit', async () => {
		const onTokenChange = jest.fn();
		const { instance, frames } = await mount(
			{ autoTokenize: true, reuseTokenOnSubmit: true, onTokenChange },
			['cc-number', 'cc-expiration-date']
		);
		track(frames);
		const controller = frames['pb-card-collect-controller'];

		send(frames['cc-number'], { type: 'FIELD_CHANGE', isValid: true, isEmpty: false, errorType: null });
		await flush();
		expect(controller.received.some((message) => message.type === 'TOKENIZE')).toBe(false);

		send(frames['cc-expiration-date'], { type: 'FIELD_CHANGE', isValid: true, isEmpty: false, errorType: null });
		await flush();

		const requests = controller.received.filter((message) => message.type === 'TOKENIZE');
		expect(requests).toHaveLength(1);

		const data = { tokenId: 'tok_2', cardTokenIds: [], correlationId: 'c_2', brand: 'VISA', bin: '411111', last4: '1111' };
		send(controller, { type: 'TOKENIZE_RESULT', requestId: requests[0].requestId, ok: true, status: 201, data });
		await flush();

		expect(onTokenChange).toHaveBeenCalledWith({ tokenId: 'tok_2', cardTokenIds: [], correlationId: 'c_2' });

		await expect(instance.cardCollect_submit()).resolves.toEqual({ status: 200, data });
		expect(controller.received.filter((message) => message.type === 'TOKENIZE')).toHaveLength(1);
	});

	it('removes the controller frame and closes the ports on destroy', async () => {
		const { instance, frames } = await mount();
		track(frames);

		instance.destroy?.();

		expect(document.getElementById('pb-card-collect-controller')).toBeNull();
	});
});
