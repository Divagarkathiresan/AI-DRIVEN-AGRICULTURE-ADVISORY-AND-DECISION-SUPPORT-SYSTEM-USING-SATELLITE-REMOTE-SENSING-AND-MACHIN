import { createOrderAttemptStore } from "@/utils/orderAttempts";
import { protectedStorage } from "./authStorage";

const key = "smart-agriculture-order-attempts";

export const { loadOrderAttempts, saveOrderAttempt, removeOrderAttempt, clearOrderAttempts } = createOrderAttemptStore({
  read: () => protectedStorage.read(key),
  write: (value) => protectedStorage.write(key, value),
  remove: () => protectedStorage.remove(key),
});
