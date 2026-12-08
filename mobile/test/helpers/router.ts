/** Shared expo-router mock (see test/setup.ts). */
export const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  navigate: jest.fn(),
  dismissTo: jest.fn(),
  canGoBack: jest.fn(() => true),
};

/** Route params returned by the mocked useLocalSearchParams(). */
export const mockParams: Record<string, string | undefined> = {};

export function setMockParams(next: Record<string, string | undefined>): void {
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  Object.assign(mockParams, next);
}
