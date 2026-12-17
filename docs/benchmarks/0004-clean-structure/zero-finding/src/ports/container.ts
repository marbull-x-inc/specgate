/** A service container, as InversifyJS or tsyringe expose one. */
export interface Container {
  /**
   * Resolves a service by its token.
   * @param token - The service token.
   * @returns The service.
   */
  get<T>(token: string): T;
}
