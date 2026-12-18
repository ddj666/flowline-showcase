import { isRunningInExpoGo } from 'expo'
import { applicationId } from 'expo-application'
import config from '../../runtime.json'

const native = !isRunningInExpoGo()
export const development = native && __DEV__ && applicationId === config.development
export const businessEnabled = development || (native && !__DEV__ && applicationId === config.demo)
export const origin = config.origin
export const probeHost = businessEnabled ? origin : 'http://127.0.0.1:8081/flowline'
