export type Person = { id: string; name: string };
export type Reaction = { id: string | null; name: string; users: Person[] };
export interface Source {
  id: string;
  postedAt: string;
  author: Person;
  content: string;
  description: string;
  account: string;
  urls: string[];
  images: string[];
  reactions: Reaction[];
}
export type Product = {
  name: string;
  price: number | null;
  quantity: number | null;
  requester: string;
};
export interface Draft {
  priority?: string;
  location: string;
  circle: string;
  products: Product[];
  memo: string;
}
export type Status = 'draft' | 'approved' | 'excluded';

export function suggest(source: Source, singleBook: string): Draft {
  const text = [source.content, source.description, source.account]
    .join('\n')
    .replace(/https?:\/\/\S+/g, '')
    .normalize('NFKC');
  const place = text
    .replaceAll('\\', '')
    .match(/([ぁ-んァ-ヶA-Za-z])\s*[-‐–ー]?\s*(\d{1,2})\s*([ab]{1,2})(?![a-z])/i);
  const users = source.reactions.find((r) => r.id === singleBook)?.users ?? [];
  const name = users.length || text.includes('新刊単品') ? '新刊単品' : '';
  return {
    location: place ? place[1]! + place[2]! + place[3]!.toLowerCase() : '',
    circle: '',
    products: [
      {
        name,
        price: null,
        quantity: users.length || null,
        requester: users.map((u) => u.name).join('、'),
      },
    ],
    memo: '',
  };
}

export function valid(d: Draft, status: Status): boolean {
  const field = (v: unknown, len: number, required = false) =>
    typeof v === 'string' && v.length <= len && (!required || !!v.trim());
  const required = status === 'approved';
  const number = (n: unknown, min: number) =>
    (!required && n === null) ||
    (typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= 99999999);
  return (
    ['draft', 'approved', 'excluded'].includes(status) &&
    !!d &&
    (d.priority === undefined || field(d.priority, 40)) &&
    field(d.location, 60, required) &&
    field(d.circle, 160, required) &&
    field(d.memo, 1000) &&
    Array.isArray(d.products) &&
    d.products.length >= 1 &&
    d.products.length <= 30 &&
    d.products.every(
      (p) =>
        p &&
        field(p.name, 160, required) &&
        field(p.requester, 500, required) &&
        number(p.price, 0) &&
        number(p.quantity, 1),
    )
  );
}
