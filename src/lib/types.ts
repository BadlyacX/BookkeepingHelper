import type { TransactionType } from "./categories";

export type Transaction = {
  id: string;
  user_id: string;
  type: TransactionType;
  occurred_on: string;
  amount: number;
  category: string;
  note: string | null;
  created_at: string;
  client_id?: string | null;
};

export type NewTransaction = {
  type: TransactionType;
  occurred_on: string;
  amount: number;
  category: string;
  note?: string;
};
