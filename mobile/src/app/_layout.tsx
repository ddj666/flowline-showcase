import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'

export default function AppLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#f5f8fc' } }}>
        <Stack.Screen name="index" />
        <Stack.Screen
          name="storage"
          options={{ headerShown: true, title: '加密存储验证', headerTitleAlign: 'center' }}
        />
        <Stack.Screen
          name="status"
          options={{ headerShown: true, title: '服务状态', headerTitleAlign: 'center', headerShadowVisible: false }}
        />
        <Stack.Screen
          name="example"
          options={{
            headerShown: true,
            title: '示例申请',
            headerTitleAlign: 'center',
            headerTintColor: '#182230',
            headerShadowVisible: false,
          }}
        />
      </Stack>
    </>
  )
}
