// Agent files (agents/*.md) are imported as text: Vite, Vitest and esbuild (--loader:.md=text) all read them so.
declare module '*.md?raw' {
  const text: string
  export default text
}
