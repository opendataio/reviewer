// Keep a worker failure local to that worker. Its next scheduled run can retry.
export async function runBackground(name, task, onError) {
  try {
    return await task();
  } catch (error) {
    return onError(name, error);
  }
}
