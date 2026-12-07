import { CardCollectProps, CardCollectResponse } from './types/types';

import './css/default.css';

import handleCardCollectV1 from './handlers/handleCardCollectV1';
import handleCardCollectV2 from './handlers/handleCardCollectV2';

export default async ({
	displayErrors,
	onFieldChange = () => {},
	validateOnChange = true,
	displayHelpIcons,
	i18nMessages,
	version = 2,
	onCardCollectFrameLoaded,
	onDCCData,
	onCardBrandCodeChange,
	pciFieldsBasePath = 'https://pci-components.paybyrd.com',
	dccUrl,
	css,
	validateOnFrame = true,
	env = 'production',
	autoTokenize,
	autoTokenizeDebounceMs,
	reuseTokenOnSubmit,
	onFormStateChange,
	onTokenChange
}: CardCollectProps = {}): Promise<CardCollectResponse> => {
	// V1 renders plain inputs in this page's DOM and hands the raw card to the
	// caller, so it only runs when explicitly asked for. Any other value gets V2,
	// where the card stays inside the PCI frames. Number() keeps plain-JS callers
	// passing the string '1' on V1, as before.
	if (Number(version) === 1) {
		return handleCardCollectV1({
			displayErrors,
			onFieldChange,
			validateOnChange,
			displayHelpIcons,
			i18nMessages,
			onCardCollectFrameLoaded
		});
	}

	return handleCardCollectV2({
		onCardCollectFrameLoaded,
		onFieldChange,
		onDCCData,
		onCardBrandCodeChange,
		pciFieldsBasePath,
		dccUrl,
		i18nMessages,
		displayErrors,
		css,
		validateOnFrame,
		env,
		autoTokenize,
		autoTokenizeDebounceMs,
		reuseTokenOnSubmit,
		onFormStateChange,
		onTokenChange
	});
};
