// Leak-free GLSL ES 3.00 shader and program compiler for WebGL2.

/** Compiles a single GLSL ES 3.00 shader stage with explicit error diagnostics. */
export function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  if (gl.isContextLost()) {
    throw new Error('Cannot compile WebGL2 shader while context is lost');
  }
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error(`gl.createShader(${type}) returned null`);
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown shader compile error';
    gl.deleteShader(shader);
    const stage = type === gl.VERTEX_SHADER ? 'vertex' : 'fragment';
    throw new Error(`WebGL2 ${stage} shader compile failed: ${log.trim()}`);
  }
  return shader;
}

/**
 * Compiles and links a GLSL ES 3.00 vertex + fragment shader pair into a `WebGLProgram`.
 * Always deletes intermediate shader objects on both success and failure so nothing leaks.
 */
export function compileProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string,
): WebGLProgram {
  if (gl.isContextLost()) {
    throw new Error('Cannot link WebGL2 program while context is lost');
  }
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  let frag: WebGLShader | null = null;
  let program: WebGLProgram | null = null;
  try {
    frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    program = gl.createProgram();
    if (!program) {
      throw new Error('gl.createProgram() returned null');
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? 'unknown program link error';
      gl.deleteProgram(program);
      program = null;
      throw new Error(`WebGL2 program link failed: ${log.trim()}`);
    }
    return program;
  } finally {
    if (program) {
      gl.detachShader(program, vert);
      if (frag) gl.detachShader(program, frag);
    }
    gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
  }
}
