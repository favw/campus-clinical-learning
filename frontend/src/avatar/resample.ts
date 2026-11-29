/** Streaming 24 kHz → 16 kHz PCM16 resampler (exact 3:2 ratio), carries leftovers between chunks. */
export class Resampler {
  private carry = new Int16Array(0)
  private byteCarry: number | null = null

  push(bytes: Uint8Array): Uint8Array {
    // Re-join a byte split across network chunks
    let buf = bytes
    if (this.byteCarry !== null) {
      buf = new Uint8Array(bytes.length + 1)
      buf[0] = this.byteCarry
      buf.set(bytes, 1)
      this.byteCarry = null
    }
    if (buf.length % 2) {
      this.byteCarry = buf[buf.length - 1]
      buf = buf.subarray(0, buf.length - 1)
    }
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const input = new Int16Array(this.carry.length + buf.length / 2)
    input.set(this.carry)
    for (let i = 0; i < buf.length / 2; i++) input[this.carry.length + i] = view.getInt16(i * 2, true)

    const groups = Math.floor(input.length / 3)
    const out = new Int16Array(groups * 2)
    for (let g = 0; g < groups; g++) {
      const a = input[g * 3], b = input[g * 3 + 1], c = input[g * 3 + 2]
      out[g * 2] = a
      out[g * 2 + 1] = (b + c) >> 1
    }
    this.carry = input.slice(groups * 3)
    const bytesOut = new Uint8Array(out.length * 2)
    const outView = new DataView(bytesOut.buffer)
    out.forEach((v, i) => outView.setInt16(i * 2, v, true))
    return bytesOut
  }
}
