// Simli preset faces (docs.simli.com/api-reference/preset-faces) for realistic mode.
// sex/age are rough looks from the preview pictures, used to suggest a face for a new patient.
export interface Face {
  name: string
  id: string
  sex?: 'female' | 'male'
  age?: number
}

export const SIMLI_FACES: Face[] = [
  { name: 'Margaret', id: '1d032d8b-0cff-4156-9f0d-f001f0738d9c', sex: 'female', age: 72 },
  { name: 'Sophie', id: '99126e69-c224-404c-9aed-80805c1c9a94', sex: 'female', age: 40 },
  { name: 'Claire', id: '5a83913c-411b-4afd-8432-b7d685e2aee6', sex: 'female', age: 45 },
  { name: 'Mei', id: '084479bf-de7c-4df0-8d9c-5484193ecd27', sex: 'female', age: 35 },
  { name: 'Tina', id: '66d1f5af-9b9b-49e2-a97f-6f5f3d59a2d5', sex: 'female', age: 32 },
  { name: 'Lina', id: '8b1a04c8-b548-452f-bf7f-04907ea9720f', sex: 'female', age: 30 },
  { name: 'Zahra', id: 'a6d08e06-038a-4b32-84ae-b02e0f0f1140', sex: 'female', age: 30 },
  { name: 'Elena', id: '80459b57-2d66-4ca7-8682-59e1c649bc53', sex: 'female', age: 28 },
  { name: 'Sara', id: 'f735e62c-dce7-4c0b-8e85-1c7e21774c45', sex: 'female', age: 27 },
  { name: 'Anna', id: '14c60d62-6ebf-424d-b626-1f4f91c33b04', sex: 'female', age: 25 },
  { name: 'Victor', id: '3bad681f-1b4a-4507-bc54-fbc675c191b7', sex: 'male', age: 58 },
  { name: 'Hank', id: '9fcd5739-bf66-49a5-b525-d02d7f0bc2fc', sex: 'male', age: 40 },
  { name: 'Daniel', id: '03ce3ee8-db97-4150-a333-8f643d48fee9', sex: 'male', age: 33 },
  { name: 'Lukas', id: 'a36d66df-a23d-4569-996b-d0e990019857', sex: 'male', age: 30 },
  { name: 'Fred', id: 'c1cf7312-5b70-454b-a3c2-a0b0b7e32caf', sex: 'male', age: 27 },
  { name: 'Mateo', id: '99767950-9d68-4783-a305-9118006d3363' },
  { name: 'Jordan', id: '3dcb9c78-8822-4e6e-913f-b629c602524a' },
  { name: 'Kate', id: 'c060fe44-9b14-43e8-b92c-83a0e230db11' },
]

const sexOf = (s: string) => (/^f|woman|female/i.test(s) ? 'female' : /^m|man|male/i.test(s) ? 'male' : undefined)

/** The face closest in age with the same sex, or null if the sex is unclear */
export function suggestFace(sex: string, age: number): Face | null {
  const want = sexOf(sex.trim())
  const options = SIMLI_FACES.filter((f) => f.sex && f.sex === want && f.age)
  return options.sort((a, b) => Math.abs(a.age! - age) - Math.abs(b.age! - age))[0] ?? null
}

export const faceLabel = (f: Face) => (f.sex && f.age ? `${f.name} (${f.sex === 'female' ? 'woman' : 'man'}, ~${f.age})` : f.name)
