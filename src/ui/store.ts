import { shallowRef, onScopeDispose } from 'vue'
import type { StoreApi } from 'zustand/vanilla'
export function useStore<T>(store: StoreApi<T>) {
  const state = shallowRef(store.getState())
  const unsubscribe = store.subscribe(next => { state.value = next })
  onScopeDispose(unsubscribe)
  return state
}
