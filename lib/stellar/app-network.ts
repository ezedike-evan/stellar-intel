/**
 * The one network this build signs for. Everything that builds, checks or signs a
 * transaction reads it from here, so the app can never accept a challenge for one
 * network and sign a payment for the other. Only an explicit `testnet` leaves mainnet.
 */
export const IS_TESTNET_APP = process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'testnet';

// Written out so that pages which only list anchors do not load the Stellar SDK.
export const APP_PASSPHRASE = IS_TESTNET_APP
  ? 'Test SDF Network ; September 2015'
  : 'Public Global Stellar Network ; September 2015';

/** What Freighter calls the network. */
export const APP_FREIGHTER_NETWORK = IS_TESTNET_APP ? 'TESTNET' : 'PUBLIC';

export const APP_NETWORK_LABEL = IS_TESTNET_APP ? 'Testnet' : 'Mainnet';

/** Why the wallet cannot be used here, or null when it is on the right network. */
export function walletNetworkError(walletNetwork: string | null): string | null {
  return walletNetwork === APP_FREIGHTER_NETWORK
    ? null
    : `Please switch Freighter to ${APP_NETWORK_LABEL}`;
}
