/** Small per-computer preferences kept in this app's web storage. */
const AMATEUR_TX = 'squawk.amateurTx';
/** New amateur-band channels transmit too (ADR-008). On unless the user turned it off. */
export const amateurTxDefault = (): boolean => { try { return localStorage.getItem(AMATEUR_TX) !== 'off'; } catch { return true; } };
export const setAmateurTxDefault = (on: boolean) => { try { localStorage.setItem(AMATEUR_TX, on ? 'on' : 'off'); } catch { /* convenience only */ } };
