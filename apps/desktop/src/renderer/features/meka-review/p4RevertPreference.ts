export const P4_REVERT_PREFERENCE_KEY = 'cindy.mekaReview.revertP4AfterShelve';

export function readP4RevertPreference(): boolean {
  try {
    return localStorage.getItem(P4_REVERT_PREFERENCE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeP4RevertPreference(enabled: boolean): void {
  try {
    localStorage.setItem(P4_REVERT_PREFERENCE_KEY, String(enabled));
  } catch {
  }
}
