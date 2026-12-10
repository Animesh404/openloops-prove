declare const __PACKAGE_VERSION__: string | undefined

export const version: string =
  typeof __PACKAGE_VERSION__ !== 'undefined'
    ? __PACKAGE_VERSION__
    : '0.1.0'
