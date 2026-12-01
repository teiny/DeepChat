declare module 'vue' {
  export interface ComponentCustomProperties {
    // uni-app 编译器注入的 renderjs 模块绑定。
    renderer: { update(content: string): void }
    audio: { configure(options: unknown): void; toggle(): void }
  }
}
import 'vue'
export {}
