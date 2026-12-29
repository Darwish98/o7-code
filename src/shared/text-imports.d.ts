// Agent files (agents/*.md) are imported as text: Vite, Vitest and esbuild (--loader:.md=text) all read them so.
declare module '*.md?raw' {
  const text: string
  export default text
}

// The film kit is handed to the filmmaker as a file, never run by Agent Ship itself.
declare module '*.js?raw' {
  const text: string
  export default text
}
