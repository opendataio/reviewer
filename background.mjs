// Keep a worker failure local to that worker. Its next scheduled run can retry.
export async function runBackground(name, task, onError) {
  try {
    await task();
  } catch (error) {
    onError(name, error);
  }
}
